// ===== TEXT IMPORT & CHARACTER MANAGEMENT MODULE =====
// Extracted from app.js for better code organization
// Contains: text import, chat, notifications, character management, click-to-roll

(function() {
    'use strict';

// Storage keys (must match storage.js)
const CHARACTERS_KEY = 'coc_characters_list';

// Map of sessionName → loginUsername from online users (for avatar URLs in chat messages)
const chatUsernameMap = {};
const CURRENT_CHARACTER_ID_KEY = 'coc_current_character_id';

function normalizeSessionName(value) {
    if (value == null) return '';
    return String(value).trim();
}

function isKeeperChatIdentity(sessionName) {
    const normalized = normalizeSessionName(sessionName);
    if (!normalized) return false;
    const upper = normalized.toUpperCase();
    // The keeper's server session is always 'SL'. Do NOT match against getPlayerName()
    // because the keeper's character sheet may show a player's name (e.g. viewing
    // Cynthia's sheet), which would wrongly identify that player as keeper.
    return upper === 'SL' || upper === 'KEEPER';
}

function getChatParticipantDisplayName(sessionName) {
    const normalized = normalizeSessionName(sessionName);
    if (!normalized) return 'Unknown';
    if (isKeeperChatIdentity(normalized)) return 'Keeper';

    if (typeof window.getDisplayNameFromSessionId === 'function') {
        const mapped = window.getDisplayNameFromSessionId(normalized);
        if (mapped && String(mapped).trim()) return mapped;
    }

    return normalized.replace(/_/g, ' ');
}

function chatSenderLabel(name, login) {
    // Chat addresses accounts, not the currently selected character sheet.
    return normalizeSessionName(login) || normalizeSessionName(name) || 'Unknown';
}

function getChatRecipientTargetSession(sessionName) {
    const normalized = normalizeSessionName(sessionName);
    if (!normalized) return '';
    if (isKeeperChatIdentity(normalized)) return 'SL';
    return normalized;
}

// Shared lookup: find login username for a session name using WHO data.
// Used by all panels (handouts, sheet-sync, broadcast) so the lookup
// logic is in one place instead of duplicated.
function lookupWhoLoginUsername(sessionName) {
    if (!sessionName) return '';
    const upper = String(sessionName).trim().toUpperCase();
    if (!upper) return '';
    if (window.lastWhoUsers && Array.isArray(window.lastWhoUsers)) {
        const entry = window.lastWhoUsers.find(u => (u.name || '').toUpperCase() === upper);
        if (entry && entry.username) return entry.username;
    }
    if (chatUsernameMap) {
        for (const key in chatUsernameMap) {
            if (key.toUpperCase() === upper && chatUsernameMap[key]) return chatUsernameMap[key];
        }
    }
    return '';
}

function buildSelfSessionNameSet(seedNames) {
    const names = new Set();
    const addName = (value) => {
        const normalized = normalizeSessionName(value);
        if (normalized) names.add(normalized.toUpperCase());
    };

    if (Array.isArray(seedNames)) {
        seedNames.forEach(addName);
    } else {
        addName(seedNames);
    }

    const keeperMode = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
    if (keeperMode) {
        addName('SL');
        // In keeper mode, do NOT add getPlayerName() — the keeper's sheet may display
        // a player's character name (e.g. viewing Cynthia's sheet), which would wrongly
        // filter that player's WHO session. The keeper's server session is always 'SL'.
    } else {
        addName(typeof window.getPlayerName === 'function' ? window.getPlayerName() : '');
    }
    return names;
}

function isSelfSessionName(sessionName, selfNamesSet) {
    const normalized = normalizeSessionName(sessionName);
    if (!normalized) return false;
    if (selfNamesSet && selfNamesSet.has(normalized.toUpperCase())) return true;
    return false;
}

function shouldHideRecipientWhenInactive(sessionName, isActive) {
    const normalized = normalizeSessionName(sessionName).toLowerCase();
    const compact = normalized
        .replace(/[\s\-]+/g, '_')
        .replace(/[^a-z0-9_]/g, '');
    return compact.startsWith('investigator') ||
        compact.startsWith('protocol_prob') ||
        compact.startsWith('protocol_probe');
}

// Create new character without alert (for import)
function createNewCharacterSilent() {
    // Get current form data before creating new
    const currentID = getCurrentCharacterID();
    if (currentID) {
        // Save current character first
        saveCurrentCharacter();
    }

    // Create new character object with unique name
    const uniqueName = generateUniqueCharacterName();
    const newChar = {
        id: generateCharacterID(),
        name: uniqueName,
        created: Date.now(),
        lastModified: Date.now(),
        data: { name: uniqueName },  // Also set name in data for form
        portrait: null,
        system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
    };

    // Add to characters list
    const characters = getAllCharacters();
    characters.push(newChar);
    saveAllCharacters(characters);

    // Set as current and load it
    setCurrentCharacterID(newChar.id);
    loadCharacter(newChar.id);

    // Update UI
    updateCharacterSelect();

    return newChar.id;
}

// Evaluate dice expression (e.g., "3D6+12", "D6+24") and return result
function evaluateDiceExpression(expr) {
    if (!expr) return null;

    let trimmed = expr.trim();

    // If it's just a number, return it
    if (/^\d+$/.test(trimmed)) {
        return parseInt(trimmed);
    }

    // Normalize: "D6" -> "1D6" (add implicit 1 if missing)
    if (/^[dD]\d+/.test(trimmed)) {
        trimmed = '1' + trimmed;
    }

    // Parse dice expression: XdY+Z or XdY-Z or XdY
    const diceMatch = trimmed.match(/^(\d+)[dD](\d+)([\+\-]\d+)?$/);
    if (diceMatch) {
        const numDice = parseInt(diceMatch[1]);
        const sides = parseInt(diceMatch[2]);
        const modifier = diceMatch[3] ? parseInt(diceMatch[3]) : 0;

        let total = 0;
        for (let i = 0; i < numDice; i++) {
            total += rollDice(sides);
        }
        return total + modifier;
    }

    return null;
}

// Check if expression is a dice roll (e.g., "3D6", "D6+24", "2D6+6")
function isDiceExpression(expr) {
    if (!expr) return false;
    const trimmed = expr.trim();
    // Allow optional leading number: "D6" or "1D6"
    return /^\d*[dD]\d+([\+\-]\d+)?$/.test(trimmed);
}

// Parse monster text and extract data (with dice rolling)
async function parseMonsterText(text) {
    // Normalize whitespace: replace various special whitespace characters with regular space
    // This handles non-breaking spaces (U+00A0) and other special whitespace that can appear
    // when text is copied from PDFs, web pages, or other sources
    text = text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ');

    const data = {};

    // Helper to extract stat value (dice or number)
    function findStatExpression(text, statName) {
        // Patterns: "STR 3D6+12", "STR 22-23", "STR: 30"
        const patterns = [
            new RegExp(`\\b${statName}\\s+([0-9dD+\\-]+)(?:\\s+\\d+)?`, 'i'),
            new RegExp(`\\b${statName}\\s*:?\\s*([0-9dD+\\-]+)`, 'i')
        ];

        for (const pattern of patterns) {
            const match = text.match(pattern);
            if (match) return match[1].trim();
        }
        return null;
    }

    // First line is the monster name
    const lines = text.split('\n').filter(l => l.trim());
    if (lines.length > 0) {
        data.monster_type = lines[0].trim();
    }

    // Extract and roll stats
    const stats = ['STR', 'CON', 'SIZ', 'INT', 'POW', 'DEX'];
    const statMap = {
        'STR': 'monster_str',
        'CON': 'monster_con',
        'SIZ': 'monster_siz',
        'INT': 'monster_int',
        'POW': 'monster_pow',
        'DEX': 'monster_dex'
    };

    for (const statName of stats) {
        const expr = findStatExpression(text, statName);
        if (expr) {
            // If it's a dice expression, roll it
            if (isDiceExpression(expr)) {
                const rolled = evaluateDiceExpression(expr);
                if (rolled !== null) {
                    data[statMap[statName]] = rolled.toString();
                }
            } else {
                // Take the first number if it's a range like "22-23"
                const rangeMatch = expr.match(/^(\d+)(?:-\d+)?$/);
                if (rangeMatch) {
                    data[statMap[statName]] = rangeMatch[1];
                } else {
                    data[statMap[statName]] = expr;
                }
            }
        }
    }

    // Extract Hit Points (can be calculated or explicit)
    // Handle various formats:
    // - "Hit Points 12", "Hit Pts: 12"
    // - Tabular: "Hit Points \t\t12"
    // - Short: "HP 11", "HP: 11"
    let hitPoints = null;
    const hpMatch = text.match(/(?:Hit\s+(?:Points?|Pts?)|HP)[:\s]+(\d+)/i);
    if (hpMatch) {
        hitPoints = parseInt(hpMatch[1]);
    }
    data.monster_hp_stat = hitPoints ? hitPoints.toString() : '';
    if (hitPoints) {
        data.monster_hp_current = hitPoints;
    }

    // Extract Move rates (can have multiple)
    // Handle: "Move 8", "MOV 3", "Move 8/12 flying"
    const moveMatches = text.match(/(?:Move|MOV)\s+(\d+)(?:\/(\d+))?/i);
    if (moveMatches) {
        data.monster_move = moveMatches[1];
        if (moveMatches[2]) {
            data.monster_move2 = moveMatches[2];
        }
    }

    // Extract SAN loss
    // Patterns:
    // - Sanity Loss: "Sanity Loss: 1/1D4 SAN"
    // - Simple: "SAN: 1D10" or "SAN: 1/1D6"
    // - Descriptive: "costs 1D10 points of SAN" or "loses 1/1D6 SAN"
    let sanFirst = null;
    let sanSecond = null;

    // Try "Sanity Loss:" format first: "Sanity Loss: 1/1D4 SAN"
    const sanLossMatch = text.match(/Sanity\s+Loss[:\s]+(?:(\d+[dD]?\d*)\s*\/\s*)?(\d+[dD]\d+)/i);
    if (sanLossMatch) {
        sanFirst = sanLossMatch[1] || null;
        sanSecond = sanLossMatch[2];
    } else {
        // Try descriptive format: "costs 1D10" or "loses 0/1D6"
        const sanDescMatch = text.match(/(?:costs?|loses?)\s+(?:(\d+[dD]?\d*)\s*\/\s*)?(\d+[dD]\d+)\s+(?:points?\s+of\s+)?SAN/i);
        if (sanDescMatch) {
            sanFirst = sanDescMatch[1] || null;
            sanSecond = sanDescMatch[2];
        } else {
            // Try simple format: "SAN: 1D10" or "SAN: 1/1D6"
            const sanSimpleMatch = text.match(/SAN[:\s]+(?:(\d+[dD]?\d*)\s*\/\s*)?(\d+[dD]?\d*)/i);
            if (sanSimpleMatch) {
                sanFirst = sanSimpleMatch[1] || null;
                sanSecond = sanSimpleMatch[2];
            }
        }
    }

    if (sanSecond) {
        if (sanFirst) {
            // Two values: first/second (lower/higher)
            data.monster_san_loss = `${sanFirst}/${sanSecond}`;
        } else {
            // One value: 0/second
            data.monster_san_loss = `0/${sanSecond}`;
        }
    } else {
        // No SAN loss found
        data.monster_san_loss = 'none';
    }

    // Extract Armor
    // Patterns: "2 point skin", "9 points", "ARMOR-2 point", "none"
    const armorMatch = text.match(/ARMOR[:\s-]*(\d+)/i) || text.match(/(\d+)\s*points?\s+(?:of\s+)?armor/i);
    if (armorMatch) {
        data.monster_armor = armorMatch[1];
    } else if (text.match(/armor.*none/i) || text.match(/no armor/i)) {
        data.monster_armor = 'none';
    } else {
        data.monster_armor = 'none';
    }

    // Extract Weapons (column format)
    // Multiple formats supported:
    // - "Weapon    Attk%    Damage"  → "Bite  40%  1D6"
    // - "Weapon    Attack    Damage" → "Bite  40%  1D6"
    // - "weapon    damage    attack%    damage" → "Gore  1D8  30%  1d8"
    // Match from "Weapon" header to end, capturing everything after the first newline
    const weaponSection = text.match(/[Ww]eapon[^\n]*\n([\s\S]*?)(?:\n\n|ARMOR|Armor|SKILLS|Skills|SPELLS|Spells|SAN|$)/i);

    if (weaponSection) {
        const weaponText = weaponSection[1];
        // Match weapon lines - try two patterns:
        // Pattern 1: Name Attack% Damage (standard)
        // Pattern 2: Name Damage Attack% Damage (Bush Pig format)

        const lines = weaponText.split('\n');
        let weaponIndex = 1;

        for (const line of lines) {
            if (weaponIndex > 3) break;
            const trimmedLine = line.trim();
            if (!trimmedLine) continue;

            // Skip header lines - any line that doesn't have a percentage is likely a header
            if (!/\d+%/.test(trimmedLine)) {
                continue;
            }

            // Try standard format: Name Attack% Damage
            // Match: "Bite 60% 1D10+4D6" or "Claw(s) 40% each 4D6"
            // Handle optional words like "each" after the percentage
            let match = trimmedLine.match(/^(.+?)\s+(\d+)%\s+(?:each\s+)?([\w\dD+\-\/]+)/i);
            if (match) {
                let name = match[1].trim();
                const attack = match[2];
                let damage = match[3].trim();

                // Check if name contains damage notation - if so, it's alternate format
                // "Gore 1D8" means we need to extract just "Gore"
                const damageInName = name.match(/^(.+?)\s+([\dD+\-]+)$/);
                if (damageInName) {
                    // This is "Gore 1D8 30% 1d8" format - ignore damage in name, use last damage
                    name = damageInName[1].trim();
                }

                // Remove trailing markers from name (*, t, ?, ‡) - do NOT include \s in the character class
                name = name.replace(/[\*t?‡]+$/, '').trim();

                // Only store if name is not empty after cleanup
                if (name && name.length > 0) {
                    data[`monster_weapon${weaponIndex}_name`] = name;
                    data[`monster_weapon${weaponIndex}_attack`] = attack;
                    data[`monster_weapon${weaponIndex}_damage`] = damage;
                    weaponIndex++;
                }
                continue;
            }
        }
    }

    // Extract Skills
    // Pattern: "SKILLS-Move Quietly 90%, Hide in Cover 75%"
    const skillsMatch = text.match(/SKILLS?[\s\-:]+(.+?)(?:\n\n|HABITAT|Habitat|SPELLS|Spells|SAN|$)/is);
    if (skillsMatch) {
        const skillsText = skillsMatch[1].trim();
        // Parse individual skills: "Skill Name XX%" including parentheses for specializations like "Language (Latin)"
        const skillPattern = /([A-Za-z][A-Za-z\s():\\/]+?)\s+(\d+)%/g;
        const skills = [];
        let match;

        while ((match = skillPattern.exec(skillsText)) !== null) {
            const skillName = match[1].trim();
            const skillValue = match[2];
            skills.push(`${skillName} ${skillValue}%`);
        }

        // Store skills in spell fields (monsters don't have dedicated skill fields)
        // One skill per field
        if (skills.length > 0) {
            for (let i = 0; i < skills.length && i < 9; i++) {
                data[`monster_spell${i + 1}`] = skills[i];
            }
        }
    }

    // Extract Spells (only if we didn't fill spell fields with skills)
    // Pattern: "Spells: Roll 1D20..." or list of spell names
    if (!data.monster_spell1) {
        const spellMatch = text.match(/Spells?:(.+?)(?:\n\n|\nSAN|$)/is);
        if (spellMatch) {
            const spellText = spellMatch[1].trim();
            // Just store the text for now
            data.monster_spell1 = spellText.substring(0, 200); // Limit length
        }
    }

    // Extract EDU if present (rare for monsters but possible)
    const eduExpr = findStatExpression(text, 'EDU');
    if (eduExpr) {
        if (isDiceExpression(eduExpr)) {
            const rolled = evaluateDiceExpression(eduExpr);
            if (rolled !== null) {
                data.monster_edu = rolled.toString();
            }
        } else {
            data.monster_edu = eduExpr;
        }
    }

    data._sheetType = 'monster';
    return data;
}

// Parse character text and extract data
function parseCharacterText(text) {
    // Normalize whitespace: replace various special whitespace characters with regular space
    // This handles non-breaking spaces (U+00A0) and other special whitespace that can appear
    // when text is copied from PDFs, web pages, or other sources
    text = text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ');

    const data = {};

    // Helper function to extract stat values from various formats
    function findStat(text, statName) {
        // Try various patterns: "STR 12", "STR: 12", "STR 12.", "Strength 12"
        const patterns = [
            new RegExp(`\\b${statName}\\s*:?\\s*(\\d+)`, 'i'),
            new RegExp(`\\b${statName}\\s*=\\s*(\\d+)`, 'i')
        ];

        for (const pattern of patterns) {
            const match = text.match(pattern);
            if (match) return parseInt(match[1]);
        }
        return null;
    }

    // Helper function to extract name, occupation, age from first line
    function parseFirstLine(text) {
        const lines = text.split('\n').filter(l => l.trim());
        if (lines.length === 0) return {};

        const firstLine = lines[0].trim();
        const result = {};

        // Try: "Name, Occupation, Age" format
        const parts = firstLine.split(',').map(p => p.trim());
        if (parts.length >= 1) result.name = parts[0];
        if (parts.length >= 2) result.occupation = parts[1];
        if (parts.length >= 3) {
            const age = parseInt(parts[2]);
            if (!isNaN(age)) result.age = age;
        }

        return result;
    }

    // Helper function to extract weapons
    function parseWeapons(text) {
        const weapons = [];
        const seenWeapons = new Set();
        let match;

        // Common weapon keywords to identify actual weapons
        const weaponKeywords = [
            'fist', 'kick', 'punch', 'head butt', 'grapple',
            'knife', 'dagger', 'sword', 'blade', 'axe', 'hatchet', 'club', 'bat', 'crowbar',
            'gun', 'pistol', 'revolver', 'rifle', 'shotgun', 'automatic', 'derringer',
            'bow', 'crossbow', 'spear', 'lance', 'whip', 'garrote', 'machete',
            '.22', '.32', '.38', '.45', '.357', '9mm', '12 gauge', '16 gauge', '20 gauge'
        ];

        // Find the weapons section (after "Weapons:" or similar)
        const weaponsSectionMatch = text.match(/Weapons?:(.+?)(?:\n\n|\nSkills?:|$)/is);
        if (weaponsSectionMatch) {
            const weaponsText = weaponsSectionMatch[1];

            // Try 4E format first: "WeaponName XX%, damage YYY" (on same line or next line)
            // Pattern captures: name, skill%, and optional damage
            const format4ePattern = /\b([A-Za-z][A-Za-z\s.0-9/'"-]*?[A-Za-z0-9])\s+(\d+)%(?:,?\s*damage\s+([0-9dD+\-\s]+(?:\s*[+]\s*(?:db|damage bonus))?))?/gi;

            while ((match = format4ePattern.exec(weaponsText)) !== null) {
                const name = match[1].trim();
                const skill = match[2];  // No % - just the number
                let damage = match[3] ? match[3].trim() : '';
                const nameLower = name.toLowerCase();

                // Skip if already added or if it looks like a skill (not a weapon)
                if (seenWeapons.has(nameLower)) {
                    continue;
                }

                // Convert "plus" to "+" in damage
                if (damage) {
                    damage = damage.replace(/\s*plus\s*/gi, '+');
                }

                // Only add if it's a known weapon keyword or very short name (likely weapon)
                if (weaponKeywords.some(w => nameLower.includes(w)) || name.split(' ').length <= 3) {
                    const weapon = { name, skill };  // No % in skill value
                    if (damage) weapon.damage = damage;
                    weapons.push(weapon);
                    seenWeapons.add(nameLower);
                }
            }

            // Try the "at XX% chance to hit" format: "Fist at 40% chance to hit, damage 1D6+db"
            if (weapons.length === 0) {
                const specificPattern = /\b([A-Za-z][A-Za-z\s.0-9]*?[A-Za-z0-9])\s+at\s+(\d+)%(?:\s+chance to hit)?(?:,?\s*damage\s+([0-9D+\-\s]+(?:plus\s+[0-9D+\-]+)?(?:\s*[+]\s*(?:db|damage bonus))?))?/gi;

                while ((match = specificPattern.exec(weaponsText)) !== null) {
                    const name = match[1].trim();
                    const skill = match[2];  // No % - just the number
                    let damage = match[3] ? match[3].trim() : '';
                    const nameLower = name.toLowerCase();

                    // Skip if already added
                    if (seenWeapons.has(nameLower)) {
                        continue;
                    }

                    // Convert "plus" to "+" in damage
                    if (damage) {
                        damage = damage.replace(/\s*plus\s*/gi, '+');
                    }

                    // Only add if it's a known weapon keyword or very short name (likely weapon)
                    if (weaponKeywords.some(w => nameLower.includes(w)) || name.split(' ').length <= 2) {
                        const weapon = { name, skill };  // No % in skill value
                        if (damage) weapon.damage = damage;
                        weapons.push(weapon);
                        seenWeapons.add(nameLower);
                    }
                }
            }

            // Only try the generic pattern (no damage) if we didn't find anything
            if (weapons.length === 0) {
                const genericPattern = /\b([A-Za-z][A-Za-z\s.0-9]*?[A-Za-z0-9])\s+(\d+)%/gi;

                while ((match = genericPattern.exec(weaponsText)) !== null) {
                    const name = match[1].trim();
                    const skill = match[2];  // No % - just the number
                    const nameLower = name.toLowerCase();

                    // Skip if already added
                    if (seenWeapons.has(nameLower)) {
                        continue;
                    }

                    // Only add if it's a known weapon keyword or very short name (likely weapon)
                    if (weaponKeywords.some(w => nameLower.includes(w)) || name.split(' ').length <= 2) {
                        weapons.push({ name, skill });  // No % in skill value
                        seenWeapons.add(nameLower);
                    }
                }
            }
        }

        return weapons;
    }

    // Helper function to extract 7e combat skills (Fighting/Firearms/Dodge)
    // These set the skill AND add weapons to weapon slots (except Brawl which is pre-filled)
    function parse7eCombatSkills(text) {
        const combatSkills = [];

        // 7e-style: "Fighting (Brawl) 40% (20/8), damage 1D3" or "Firearms (.22 Auto) 35% (17/7), damage 1D6"
        // Capture: type, specialization, skill%, optional (half/fifth), optional damage
        const combat7ePattern = /\b(Fighting|Firearms)\s*\(([^)]+)\)\s*(\d+)%(?:\s*\((\d+)\/(\d+)\))?(?:[,\s]*damage\s+(\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+|db|damage\s*bonus))*)?)?/gi;
        let match;

        // Track the last Fighting skill value for "or" weapons
        let lastFightingValue = null;
        let lastFightingHalf = null;
        let lastFightingFifth = null;

        while ((match = combat7ePattern.exec(text)) !== null) {
            const combatType = match[1].trim(); // Fighting or Firearms
            const specialization = match[2].trim(); // Brawl, .22 Auto, etc.
            const skillValue = match[3];
            const halfValue = match[4] || Math.floor(parseInt(skillValue) / 2).toString();
            const fifthValue = match[5] || Math.floor(parseInt(skillValue) / 5).toString();
            const damage = match[6] || '';

            combatSkills.push({
                type: combatType.toLowerCase(),
                specialization,
                value: skillValue,
                half: halfValue,
                fifth: fifthValue,
                damage: damage.replace(/\s+/g, ' ').trim()
            });

            // Remember Fighting skill for "or" weapons
            if (combatType.toLowerCase() === 'fighting') {
                lastFightingValue = skillValue;
                lastFightingHalf = halfValue;
                lastFightingFifth = fifthValue;
            }
        }

        // Capture additional "or" weapons that use Fighting skill
        // Pattern: "or Brass Knuckles, damage 1D3 + 1" or "or Stiletto Knife, damage 1D4 + 2"
        if (lastFightingValue) {
            const orWeaponPattern = /\bor\s+([A-Za-z][A-Za-z\s]*?)(?:,\s*damage\s+(\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+|db|damage\s*bonus))*))/gi;
            while ((match = orWeaponPattern.exec(text)) !== null) {
                const weaponName = match[1].trim();
                const damage = match[2] || '';

                // Skip if it's another Fighting/Firearms entry
                if (weaponName.toLowerCase().startsWith('fighting') ||
                    weaponName.toLowerCase().startsWith('firearms')) {
                    continue;
                }

                combatSkills.push({
                    type: 'melee_weapon',
                    specialization: weaponName,
                    value: lastFightingValue,
                    half: lastFightingHalf,
                    fifth: lastFightingFifth,
                    damage: damage.replace(/\s+/g, ' ').trim()
                });
            }
        }

        // Also capture Dodge: "Dodge 35% (17/7)" - no specialization, no damage
        const dodgePattern = /\bDodge\s+(\d+)%(?:\s*\((\d+)\/(\d+)\))?/gi;
        while ((match = dodgePattern.exec(text)) !== null) {
            const skillValue = match[1];
            const halfValue = match[2] || Math.floor(parseInt(skillValue) / 2).toString();
            const fifthValue = match[3] || Math.floor(parseInt(skillValue) / 5).toString();

            combatSkills.push({
                type: 'dodge',
                specialization: '',
                value: skillValue,
                half: halfValue,
                fifth: fifthValue,
                damage: ''
            });
        }

        return combatSkills;
    }

    // Helper function to extract skills
    function parseSkills(text) {
        const skills = [];

        // Find the skills section (after "Skills:" or "Skills (text):" or similar)
        // Stop at known section headers, double newlines, or end of string
        // Don't stop at just any uppercase letter - skill names start with uppercase too!
        // Handle cases like "Skills (between the two of them):" with optional parenthetical text
        const skillsSectionMatch = text.match(/Skills?(?:\s*\([^)]*\))?:(.+?)(?:\n\n|\n(?:Weapons?|Combat|Spells?|Languages?|Equipment|Gear|Background|Notes?|Backstory|Description|Occupation|Possessions|Items?):|$)/is);
        if (!skillsSectionMatch) return skills;

        const skillsText = skillsSectionMatch[1];

        // Match patterns like "Dance 65%", "Drive Automobile 40%", "Language (Latin) 60%"
        const skillPattern = /([A-Za-z][A-Za-z\s():\\/]+?)\s+(\d+)%/g;
        let match;

        while ((match = skillPattern.exec(skillsText)) !== null) {
            let name = match[1].trim();
            const value = match[2];

            // Clean up skill names with unbalanced parentheses
            // e.g., "Chemistry)" from "(Chemistry) 35%" where the leading ( wasn't captured
            const openCount = (name.match(/\(/g) || []).length;
            const closeCount = (name.match(/\)/g) || []).length;
            if (closeCount > openCount) {
                // Remove trailing ) that don't have matching (
                name = name.replace(/\)+$/, '');
            }
            // Clean up category:specialization format like "Sciences: (Biology)" -> "Sciences (Biology)"
            name = name.replace(/:\s*\(/g, ' (');
            // Also clean up trailing colons from category prefixes like "Sciences:"
            name = name.replace(/:+$/, '').trim();

            // Filter out weapons and stats
            if (!['Fist', 'Kick', 'Punch', 'STR', 'DEX', 'INT', 'CON', 'APP', 'POW', 'SIZ', 'SAN', 'EDU'].includes(name)) {
                skills.push({ name, value: value + '%' });
            }
        }

        return skills;
    }

    // Parse first line for name, occupation, age
    const headerData = parseFirstLine(text);
    if (headerData.name) data.name = headerData.name;
    if (headerData.occupation) data.occupation = headerData.occupation;
    if (headerData.age) data.age = headerData.age;

    // Extract statistics
    const stats = {
        'STR': 'str', 'Strength': 'str',
        'DEX': 'dex', 'Dexterity': 'dex',
        'INT': 'int', 'Intelligence': 'int',
        'CON': 'con', 'Constitution': 'con',
        'APP': 'app', 'Appearance': 'app',
        'POW': 'pow', 'Power': 'pow',
        'SIZ': 'siz', 'Size': 'siz',
        'SAN': 'san', 'Sanity': 'san',
        'EDU': 'edu', 'Education': 'edu'
    };

    for (const [statName, fieldId] of Object.entries(stats)) {
        const value = findStat(text, statName);
        if (value !== null) data[fieldId] = value;
    }

    // Extract Hit Points
    const hpMatch = text.match(/Hit\s+Points?\s*:?\s*(\d+)/i);
    if (hpMatch) data.hitPoints = parseInt(hpMatch[1]);

    // Extract Damage Bonus
    const dbMatch = text.match(/Damage\s+Bonus\s*:?\s*([-+]?\d*[dD]?\d+|none|0)/i);
    if (dbMatch) data.damageBonus = dbMatch[1];

    // Extract weapons
    data.weapons = parseWeapons(text);

    // Extract 7e combat skills (Fighting/Firearms) - these become skills, not weapons
    data.combatSkills = parse7eCombatSkills(text);

    // Extract skills
    data.skills = parseSkills(text);

    // Extract background: everything NOT matched by structured parsing
    // Remove the structured sections (stats, weapons, skills) from text
    let backgroundText = text;

    // Remove statistics section - match entire paragraph/sentence containing stat keywords
    // This handles formats like "Lord Jeffrey's statistics are: Strength 12. Constitution 16. ..."
    backgroundText = backgroundText.replace(/[^\n]*(?:statistics|stats)[^:]*:[^\n]*/gi, '');

    // Also remove any standalone lines with multiple stat patterns (in case "statistics:" is missing)
    backgroundText = backgroundText.replace(/[^\n]*(?:Strength|STR)\s+\d+[^\n]*(?:Constitution|CON)[^\n]*(?:Size|SIZ)[^\n]*/gi, '');

    // Remove weapons section
    backgroundText = backgroundText.replace(/Weapons?:[^\n]*/gi, '');

    // Remove skills section
    backgroundText = backgroundText.replace(/Skills?:[^\n]*/gi, '');

    // Clean up: remove name/occupation/age line (first line if it matches pattern)
    const lines = backgroundText.split('\n').filter(line => {
        const trimmed = line.trim();
        // Remove lines matching "Name, Occupation, Age" pattern
        if (trimmed.match(/^[^,]+,\s*[^,]+,\s*\d+\s*$/)) {
            return false;
        }
        return true;
    });
    backgroundText = lines.join('\n');

    // Clean up extra whitespace and newlines
    backgroundText = backgroundText.replace(/\n{3,}/g, '\n\n').trim();

    // Only store background if there's actual content left
    if (backgroundText.length > 0) {
        data.background = backgroundText;
    }

    return data;
}

// Detect if text is in multi-character tabular format
// Example:
// FIVE DEVOTED BROTHERS...
//            one two three four five
// STR 10 15 13 16 14
// CON 14 15 18 15 13
function isMultiCharacterFormat(text) {
    // Normalize whitespace
    text = text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ');

    // Look for stat lines with multiple numbers (3+ numbers after stat name)
    const statLinePattern = /^(STR|CON|SIZ|S1Z|INT|DEX|POW|APP|EDU|SAN|HP)\s+(\d+\s+){2,}\d+\s*$/im;
    return statLinePattern.test(text);
}

// Parse multi-character tabular format for 1990s
// Returns array of character data objects
function parseMultiCharacter1990s(text) {
    // Normalize whitespace
    text = text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ');

    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    const characters = [];

    // Find the header/group name (first non-empty line)
    let groupName = '';
    let nameLineIndex = -1;
    let characterNames = [];

    // Look for the line with character names (line before first stat line)
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Check if this is a stat line
        if (/^(STR|CON|SIZ|S1Z|INT|DEX|POW|APP|EDU|SAN|HP)\s+\d+/i.test(line)) {
            // The previous non-stat line might have names
            if (i > 0) {
                // Check the line before for names
                const prevLine = lines[i - 1];
                if (!/^(STR|CON|SIZ|S1Z|INT|DEX|POW|APP|EDU|SAN|HP)\s+/i.test(prevLine)) {
                    // This could be the names line - split by whitespace
                    characterNames = prevLine.trim().split(/\s+/).filter(n => n);
                    nameLineIndex = i - 1;
                }
            }
            // Group name is everything before the names line
            if (nameLineIndex > 0) {
                groupName = lines.slice(0, nameLineIndex).join(' ').trim();
            } else if (i > 0) {
                groupName = lines[0];
            }
            break;
        }
    }

    // If no names found, generate numbered names based on stat count
    if (characterNames.length === 0) {
        // Count values in first stat line
        for (const line of lines) {
            const match = line.match(/^(STR|CON|SIZ|S1Z|INT|DEX|POW|APP|EDU|SAN|HP)\s+(.+)$/i);
            if (match) {
                const values = match[2].trim().split(/\s+/).filter(v => /^\d+$/.test(v));
                for (let i = 0; i < values.length; i++) {
                    characterNames.push(`Character ${i + 1}`);
                }
                break;
            }
        }
    }

    // Initialize character objects with full name (group name + individual name)
    const numChars = characterNames.length;
    for (let i = 0; i < numChars; i++) {
        const individualName = characterNames[i].charAt(0).toUpperCase() + characterNames[i].slice(1).toLowerCase();
        // Create full name: "GROUP NAME Individual" (e.g., "Five Devoted Brothers Of The Yellow Sign One")
        const fullName = groupName ? `${groupName} ${individualName}` : individualName;
        characters.push({
            name: fullName,
            shortName: individualName,
            groupName: groupName
        });
    }

    // Parse stat lines
    const statMap = {
        'STR': 'str', 'CON': 'con', 'SIZ': 'siz', 'S1Z': 'siz', // S1Z is OCR error for SIZ
        'INT': 'int', 'DEX': 'dex', 'POW': 'pow', 'APP': 'app',
        'EDU': 'edu', 'SAN': 'san', 'HP': 'hp'
    };

    for (const line of lines) {
        const match = line.match(/^(STR|CON|SIZ|S1Z|INT|DEX|POW|APP|EDU|SAN|HP)\s+(.+)$/i);
        if (match) {
            const statName = match[1].toUpperCase();
            const fieldName = statMap[statName];
            const values = match[2].trim().split(/\s+/).filter(v => /^\d+$/.test(v));

            for (let i = 0; i < Math.min(values.length, numChars); i++) {
                characters[i][fieldName] = parseInt(values[i]);
            }
        }
    }

    // Calculate derived stats for each character
    for (const char of characters) {
        // Calculate SAN from POW * 5 if SAN not explicitly provided
        if (char.san === undefined && char.pow !== undefined) {
            char.san = char.pow * 5;
        }

        // Calculate HP from (CON + SIZ) / 2 if HP not explicitly provided
        if (char.hp === undefined && char.con !== undefined && char.siz !== undefined) {
            char.hp = Math.floor((char.con + char.siz) / 2);
        }

        // Store MP value (equal to POW for checkbox setting)
        if (char.pow !== undefined) {
            char.mp = char.pow;
        }
    }

    // Parse shared Damage Bonus
    const dbMatch = text.match(/Damage\s+Bonus(?:\s+for\s+All)?[:\s]+([^\n]+)/i);
    if (dbMatch) {
        let db = dbMatch[1].trim().replace(/\.$/, '');
        if (db.toLowerCase() === 'none') db = '0';
        for (const char of characters) {
            char.damageBonus = db;
        }
    }

    // Parse shared weapons using the existing function logic
    const weapons = [];
    const weaponsSectionMatch = text.match(/Weapons?:(.+?)(?:\n\s*(?:Mind\s*Powers?:|Mental\s*Powers?:|Skills?:|Languages?:|Spells?:|Armor:|Items?:|$))/is);
    if (weaponsSectionMatch) {
        const weaponsText = weaponsSectionMatch[1];
        // Pattern for weapon parsing
        const weaponPattern = /([A-Za-z0-9][A-Za-z .0-9/'*()-]*?)\s+(\d+)%/gi;
        let weaponMatch;
        const seenWeapons = new Set();

        while ((weaponMatch = weaponPattern.exec(weaponsText)) !== null) {
            const name = weaponMatch[1].trim();
            const skill = weaponMatch[2];
            const nameLower = name.toLowerCase();

            if (seenWeapons.has(nameLower)) continue;
            seenWeapons.add(nameLower);

            // Try to find damage
            // Use explicit dice notation to avoid consuming 'd' from 'db'
            // Pattern: XdY, then any combo of +/-N or +/-XdY, optional /XdY for multi-range, optional +db
            // Examples: 1D4, 1D4+2, 1D4+2+1D4, 1D4+1D4+db, 4D6/2D6/1D6
            const afterPercent = weaponsText.substring(weaponMatch.index + weaponMatch[0].length);
            const damageMatch = afterPercent.match(/^[^%]*?damage\s+(\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+[dD]\d+|\d+))*(?:\s*\/\s*\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+[dD]\d+|\d+))*)*(?:\s*[+\-]\s*(?:db|damage bonus))?)/i);
            let damage = '';
            if (damageMatch) {
                // Just remove whitespace, preserve original case
                damage = damageMatch[1].replace(/\s+/g, '');
            }

            weapons.push({ name, skill: skill + '%', damage });
        }
    }

    // Parse shared skills
    // Regex uses lookahead to match until next section or end of string
    // The (?=...|$) allows matching at end-of-string without requiring newline
    const skills = [];
    const skillsSectionMatch = text.match(/Skills?:\s*(.+?)(?=\n\s*(?:Languages?:|Spells?\*?:|Items?:)|$)/is);
    if (skillsSectionMatch) {
        const skillsText = skillsSectionMatch[1];
        // Include parentheses and colons for specializations like "Language (Latin)" and "Sciences: (Biology)"
        const skillPattern = /([A-Za-z][A-Za-z\s():\\/]*?)\s+(\d+)%/g;
        let skillMatch;

        while ((skillMatch = skillPattern.exec(skillsText)) !== null) {
            const name = skillMatch[1].trim();
            const value = skillMatch[2];
            skills.push({ name, value: value + '%' });
        }
    }

    // Apply shared attributes to all characters
    for (const char of characters) {
        char.weapons = weapons;
        char.skills = skills;
    }

    return characters;
}

// Parse 1990s character text format
// Example format:
// Reverend SAMSON GARVEY, leader of Church of the Glorious Return, age 49
// STR 8  CON 16  SIZ 12  INT 18  POW 18
// DEX 12  APP 7  EDU 12  SAN 0  HP 14
// Damage Bonus: None
// Weapons: Walking Stick 56% (enchanted with Enchant Cane), damage 1d8 + 1
// Skills: Astronomy 28%, Cthulhu Mythos 24%, Drive Auto 21%, Listen 48%
// Languages: Arabic 25%, English 90%, Ghoul 17%
// Spells: Blight Crop, Contact Nyarlathotep, Dread Curse of Azathoth
function parse1990sCharacterText(text) {
    // Normalize whitespace: replace various special whitespace characters with regular space
    // This handles non-breaking spaces (U+00A0) and other special whitespace that can appear
    // when text is copied from PDFs, web pages, or other sources
    text = text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ');

    const data = {};

    // Helper function to extract stat values
    function findStat(text, statName) {
        // Pattern: "STR 12", "STR: 12", multiple spaces between stats
        const pattern = new RegExp(`\\b${statName}\\s+(\\d+)`, 'i');
        const match = text.match(pattern);
        return match ? parseInt(match[1]) : null;
    }

    // Convert name to proper case (e.g., "JOHN SMITH" -> "John Smith")
    function toProperCase(name) {
        if (!name) return name;
        return name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    }

    // Parse first line for name, occupation/description, age
    // Supports both formats:
    // - "NAME, age XX, OCCUPATION" (occupation after age)
    // - "NAME, OCCUPATION, age XX" (occupation before age)
    function parseFirstLine(text) {
        const lines = text.split('\n').filter(l => l.trim());
        if (lines.length === 0) return {};

        // Find the line with character info - look for line containing "age XX"
        // This handles cases where first line is a header (e.g., "THE BROTHERHOOD PURSUIT TEAM")
        let charLine = lines[0].trim();
        for (const line of lines) {
            if (/\bage\s+\d+/i.test(line)) {
                charLine = line.trim();
                break;
            }
        }

        const result = {};

        // Split on "age XX" to get parts before and after
        const ageMatch = charLine.match(/^(.+?),?\s*age\s+(\d+),?\s*(.*)$/i);
        if (ageMatch) {
            const beforeAge = ageMatch[1].trim().replace(/,+$/, '').trim();
            const afterAge = ageMatch[3].trim().replace(/,+$/, '').trim();

            // Age
            result.age = parseInt(ageMatch[2]);

            // Check if occupation is AFTER age (traditional format)
            if (afterAge) {
                result.name = toProperCase(beforeAge);
                result.occupation = afterAge;
            } else {
                // Occupation is BEFORE age - split beforeAge on first comma
                // Format: "NAME, OCCUPATION, age XX"
                const firstCommaIndex = beforeAge.indexOf(',');
                if (firstCommaIndex > 0) {
                    const name = beforeAge.substring(0, firstCommaIndex).trim();
                    const occupation = beforeAge.substring(firstCommaIndex + 1).trim().replace(/,+$/, '');
                    result.name = toProperCase(name);
                    if (occupation) {
                        result.occupation = occupation;
                    }
                } else {
                    // No comma, just a name
                    result.name = toProperCase(beforeAge);
                }
            }
        } else {
            // Fallback: no age found, use comma-separated format
            const commaParts = charLine.split(',').map(p => p.trim()).filter(p => p);

            if (commaParts.length >= 1) {
                let name = commaParts[0].replace(/[,.\s]+$/, '');
                result.name = toProperCase(name);
            }
            if (commaParts.length >= 2) {
                result.occupation = commaParts.slice(1).join(', ');
            }
        }

        return result;
    }

    // Parse weapons with 1990s format
    function parseWeapons1990s(text) {
        const weapons = [];

        // Find the weapons section (stop at Skills:, Languages:, Spells:, or Armor:)
        // Allow optional whitespace after newline before section headers
        const weaponsSectionMatch = text.match(/Weapons?:(.+?)(?:\n\s*(?:Skills?:|Languages?:|Spells?:|Armor:)|$)/is);
        if (!weaponsSectionMatch) return weapons;

        const weaponsText = weaponsSectionMatch[1];

        // Pattern: "Weapon Name XX% [optional: X shots per round], damage XdX + X"
        // Allow weapon names to start with numbers (e.g., "9mm Glock")
        // Allow * in weapon names for footnote references (e.g., "Gas Gun*")
        // Allow parentheticals before OR after percentage (e.g., "12-gauge Shotgun (2B) 40%")
        // Capture optional "X shots per round" or "X shots/round" or "X attacks" as attacks value
        // Allow multi-range damage with slashes (e.g., "4D6/2D6/1D6" for shotguns)
        // IMPORTANT: Use space ` ` not `\s` in weapon name to prevent matching across newlines
        // IMPORTANT: Damage pattern must explicitly match dice notation to avoid consuming 'd' from 'db'
        // Damage format: XdY, then any combo of +/-N or +/-XdY, optional /XdY for multi-range, optional +db
        // Examples: 1D4, 1D4+2, 1D4+2+1D4, 1D4+1D4+db, 4D6/2D6/1D6
        const weaponPattern = /([A-Za-z0-9][A-Za-z .0-9/'*-]*?)(?:\s+\([^)]*\))? +(\d+)%(?:\s*\([^)]*\))?(?:,?\s*(\d+)\s*(?:shots?(?:\s*per\s*round|\/round)?|attacks?))?(?:,?\s*damage\s+(\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+[dD]\d+|\d+))*(?:\s*\/\s*\d+[dD]\d+(?:\s*[+\-]\s*(?:\d+[dD]\d+|\d+))*)*(?:\s*[+\-]\s*(?:db|damage bonus))?))?/gi;

        let match;
        const seenWeapons = new Set();

        while ((match = weaponPattern.exec(weaponsText)) !== null) {
            const name = match[1].trim();
            const skill = match[2];
            const attacks = match[3] || '';
            let damage = match[4] ? match[4].trim() : '';
            const nameLower = name.toLowerCase();

            if (seenWeapons.has(nameLower)) continue;

            // Normalize damage notation - just remove whitespace, preserve original case
            if (damage) {
                damage = damage.replace(/\s+/g, '');
            }

            weapons.push({
                name,
                skill: skill + '%',
                attacks: attacks,
                damage: damage || ''
            });
            seenWeapons.add(nameLower);
        }

        return weapons;
    }

    // Parse skills with 1990s format
    function parseSkills1990s(text) {
        const skills = [];

        // Find the skills section (stops at Languages: or Spells: or end)
        const skillsSectionMatch = text.match(/Skills?:(.+?)(?:\n*(?:Languages?:|Spells?:)|$)/is);
        if (!skillsSectionMatch) return skills;

        const skillsText = skillsSectionMatch[1];

        // Pattern: "Skill Name (specialization) XX%" or "Skill Name XX%"
        // Allow hyphens in skill names (e.g., "Mi-go Lore")
        // Hyphen at start of character class to ensure it's treated as literal
        const skillPattern = /([A-Za-z][-A-Za-z\s]*?)(?:\s*\(([^)]+)\))?\s+(\d+)%/g;
        let match;

        // Stats and weapons to exclude from skills (exact match only)
        const excludeTermsExact = ['str', 'dex', 'int', 'con', 'app', 'pow', 'siz', 'san', 'edu', 'hp'];
        // Weapons can use partial match since they're longer words
        const excludeTermsPartial = ['fist', 'punch', 'kick', 'head butt', 'grapple', 'damage'];

        while ((match = skillPattern.exec(skillsText)) !== null) {
            const baseName = match[1].trim();
            const specialization = match[2] ? match[2].trim() : null;
            const value = match[3];
            const baseNameLower = baseName.toLowerCase();

            // Skip if it's an exact stat match OR contains a weapon term
            const isExactStat = excludeTermsExact.some(term => baseNameLower === term);
            const containsWeapon = excludeTermsPartial.some(term => baseNameLower.includes(term));

            if (!isExactStat && !containsWeapon) {
                skills.push({
                    name: baseName,
                    specialization: specialization,
                    value: value + '%'
                });
            }
        }

        return skills;
    }

    // Parse languages section
    function parseLanguages1990s(text) {
        const languages = [];
        const seenLanguages = new Set();

        // Known languages to look for
        const knownLanguages = [
            // Common real-world languages
            'english', 'french', 'german', 'spanish', 'italian', 'portuguese', 'russian',
            'chinese', 'japanese', 'korean', 'arabic', 'latin', 'greek', 'hebrew',
            'dutch', 'polish', 'swedish', 'norwegian', 'danish', 'finnish', 'hungarian',
            'czech', 'turkish', 'hindi', 'bengali', 'persian', 'farsi', 'urdu',
            'swahili', 'egyptian', 'ancient greek', 'classical greek', 'modern greek',
            'mandarin', 'cantonese', 'vietnamese', 'thai', 'indonesian', 'malay',
            // Lovecraftian/Mythos languages
            'aklo', 'r\'lyehian', 'rlyehian', 'naacal', 'hyperborean', 'tsath-yo',
            'elder thing', 'elder script', 'mi-go', 'ghoul', 'ghoulish', 'yithian',
            'deep one', 'serpent people', 'valusian', 'cthuvian', 'pnakotic',
            'zanthu', 'eltdown', 'senzar', 'enochian', 'muvian', 'lemurian'
        ];

        // Helper to check if a name is a known language
        const isKnownLanguage = (name) => {
            const lower = name.toLowerCase();
            return knownLanguages.some(lang => lower === lang || lower.includes(lang) || lang.includes(lower));
        };

        // First, try to find a dedicated "Languages:" section
        const langSectionMatch = text.match(/Languages?:\s*(.+?)(?=\n\s*(?:Spells?:|Notes?:|Skills?:)|\n\s*\n|$)/is);
        if (langSectionMatch) {
            const langText = langSectionMatch[1];
            const langPattern = /([A-Za-z][A-Za-z'\-\s]*?)\s+(\d+)%/g;
            let match;

            while ((match = langPattern.exec(langText)) !== null) {
                const name = match[1].trim();
                const value = match[2];
                const nameLower = name.toLowerCase();
                if (name && name.length > 0 && !seenLanguages.has(nameLower)) {
                    languages.push({ name, value: value + '%' });
                    seenLanguages.add(nameLower);
                }
            }
        }

        // Also scan the skills section for known languages (in case they're mixed in)
        const skillsSectionMatch = text.match(/Skills?:(.+?)(?:\n*(?:Languages?:|Spells?:)|$)/is);
        if (skillsSectionMatch) {
            const skillsText = skillsSectionMatch[1];
            // Include parentheses and colons for specializations like "Language (Latin)"
            const skillPattern = /([A-Za-z][A-Za-z\s():\\/]*?)\s+(\d+)%/g;
            let match;

            while ((match = skillPattern.exec(skillsText)) !== null) {
                const name = match[1].trim();
                const value = match[2];
                const nameLower = name.toLowerCase();

                // If it's a known language and we haven't seen it yet, add it
                if (isKnownLanguage(name) && !seenLanguages.has(nameLower)) {
                    languages.push({ name, value: value + '%' });
                    seenLanguages.add(nameLower);
                }
            }
        }

        return languages;
    }

    // Parse spells section
    function parseSpells1990s(text) {
        const spells = [];

        // Find the spells section
        // Allow optional asterisk after "Spells" (e.g., "Spells*:" for footnote references)
        // Stop at other section headers or end of text
        // Use alternation to handle both newline-before-next-section AND end-of-string
        const spellsSectionMatch = text.match(/Spells?\*?:\s*(.+?)(?=\n\s*(?:\*\s|Mental Powers:|Skills:|Items:|Armor:|Languages?:)|$)/is);
        if (!spellsSectionMatch) return spells;

        const spellsText = spellsSectionMatch[1].trim();

        // Spells are comma-separated, remove trailing periods
        const spellList = spellsText
            .replace(/\.+$/, '')  // Remove trailing periods
            .split(',')
            .map(s => s.trim())
            .filter(s => s && !s.startsWith('*'));  // Filter out footnotes
        return spellList;
    }

    // Parse first line for name, occupation, age
    const headerData = parseFirstLine(text);
    if (headerData.name) data.name = headerData.name;
    if (headerData.occupation) data.occupation = headerData.occupation;
    if (headerData.age) data.age = headerData.age;

    // Extract statistics (same field IDs as other editions)
    const stats = ['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU', 'SAN'];
    const statFieldMap = {
        'STR': 'str', 'CON': 'con', 'SIZ': 'siz', 'DEX': 'dex',
        'APP': 'app', 'INT': 'int', 'POW': 'pow', 'EDU': 'edu', 'SAN': 'san'
    };

    for (const statName of stats) {
        const value = findStat(text, statName);
        if (value !== null) {
            data[statFieldMap[statName]] = value;
        }
    }

    // Extract HP (1990s lists it explicitly)
    const hpMatch = text.match(/\bHP\s+(\d+)/i);
    if (hpMatch) data.hp = parseInt(hpMatch[1]);

    // Extract Damage Bonus
    const dbMatch = text.match(/Damage\s+Bonus\s*:?\s*([-+]?\d*[dD]?\d+|none|0)/i);
    if (dbMatch) {
        data.damageBonus = dbMatch[1].toLowerCase() === 'none' ? '0' : dbMatch[1];
    }

    // Extract weapons
    data.weapons = parseWeapons1990s(text);

    // Extract skills
    data.skills = parseSkills1990s(text);

    // Extract languages
    data.languages = parseLanguages1990s(text);

    // Extract spells
    data.spells = parseSpells1990s(text);

    return data;
}

// Preview the import
async function previewImport() {
    const textarea = document.getElementById('importTextArea');
    const previewDiv = document.getElementById('importPreview');
    const previewContent = document.getElementById('importPreviewContent');

    const text = textarea.value.trim();
    if (!text) {
        showCustomAlert('Please paste text first', {
            title: 'No Text',
            type: 'warning',
            icon: '📋'
        });
        return;
    }

    const isMonster = isMonsterSheetActive();
    const is1990s = document.body.classList.contains('system-coc-1990s');
    const isMultiChar = is1990s && isMultiCharacterFormat(text);

    // Select appropriate parser based on current mode
    let data;
    let multiCharData = null;
    if (isMonster) {
        data = await parseMonsterText(text);
    } else if (isMultiChar) {
        multiCharData = parseMultiCharacter1990s(text);
        data = multiCharData[0] || {}; // Use first character for compatibility
    } else if (is1990s) {
        data = parse1990sCharacterText(text);
    } else {
        data = parseCharacterText(text);
    }

    // Build preview text
    let preview = '';

    // Multi-character preview
    if (isMultiChar && multiCharData && multiCharData.length > 0) {
        preview += `📋 MULTI-CHARACTER IMPORT (${multiCharData.length} characters)\n`;
        if (multiCharData[0].groupName) {
            preview += `Group: ${multiCharData[0].groupName}\n`;
        }
        preview += '\n';

        for (let i = 0; i < multiCharData.length; i++) {
            const char = multiCharData[i];
            preview += `━━━ ${char.shortName || char.name} ━━━\n`;
            preview += `Full Name: ${char.name}\n`;
            preview += 'Stats: ';
            const stats = [];
            if (char.str !== undefined) stats.push(`STR ${char.str}`);
            if (char.con !== undefined) stats.push(`CON ${char.con}`);
            if (char.siz !== undefined) stats.push(`SIZ ${char.siz}`);
            if (char.int !== undefined) stats.push(`INT ${char.int}`);
            if (char.pow !== undefined) stats.push(`POW ${char.pow}`);
            if (char.dex !== undefined) stats.push(`DEX ${char.dex}`);
            preview += stats.join(', ') + '\n';
            // Show derived stats
            const derived = [];
            if (char.hp !== undefined) derived.push(`HP ${char.hp}`);
            if (char.san !== undefined) derived.push(`SAN ${char.san}`);
            if (char.mp !== undefined) derived.push(`MP ${char.mp}`);
            if (derived.length > 0) {
                preview += 'Derived: ' + derived.join(', ') + '\n';
            }
            preview += '\n';
        }

        // Shared attributes
        if (multiCharData[0].damageBonus) {
            preview += `\nShared Damage Bonus: ${multiCharData[0].damageBonus}\n`;
        }
        if (multiCharData[0].weapons && multiCharData[0].weapons.length > 0) {
            preview += `\nShared Weapons (${multiCharData[0].weapons.length}):\n`;
            multiCharData[0].weapons.forEach(w => {
                preview += `  ${w.name}: ${w.skill}${w.damage ? ` (${w.damage})` : ''}\n`;
            });
        }
        if (multiCharData[0].skills && multiCharData[0].skills.length > 0) {
            preview += `\nShared Skills (${multiCharData[0].skills.length}):\n`;
            multiCharData[0].skills.slice(0, 8).forEach(s => {
                preview += `  ${s.name}: ${s.value}\n`;
            });
            if (multiCharData[0].skills.length > 8) {
                preview += `  ... and ${multiCharData[0].skills.length - 8} more\n`;
            }
        }
    } else if (isMonster) {
        // Monster preview
        if (data.monster_type) preview += `Monster: ${data.monster_type}\n`;

        preview += '\nStatistics:\n';
        const monsterStats = ['monster_str', 'monster_con', 'monster_siz', 'monster_int', 'monster_pow', 'monster_dex'];
        const statLabels = ['STR', 'CON', 'SIZ', 'INT', 'POW', 'DEX'];
        for (let i = 0; i < monsterStats.length; i++) {
            if (data[monsterStats[i]]) {
                preview += `  ${statLabels[i]}: ${data[monsterStats[i]]}\n`;
            }
        }

        if (data.monster_hp_stat) preview += `  Hit Points: ${data.monster_hp_stat}\n`;
        if (data.monster_move) preview += `  Move: ${data.monster_move}`;
        if (data.monster_move2) preview += `/${data.monster_move2}`;
        if (data.monster_move || data.monster_move2) preview += '\n';

        if (data.monster_san_loss) preview += `  SAN Loss: ${data.monster_san_loss}\n`;
        if (data.monster_armor) preview += `  Armor: ${data.monster_armor}\n`;

        // Weapons
        let weaponCount = 0;
        for (let i = 1; i <= 3; i++) {
            if (data[`monster_weapon${i}_name`]) weaponCount++;
        }
        if (weaponCount > 0) {
            preview += '\nWeapons:\n';
            for (let i = 1; i <= 3; i++) {
                const name = data[`monster_weapon${i}_name`];
                const attack = data[`monster_weapon${i}_attack`];
                const damage = data[`monster_weapon${i}_damage`];
                if (name) {
                    preview += `  ${name}: ${attack}% (${damage || '?'})\n`;
                }
            }
        }

        // Skills/Spells (stored in spell fields)
        let hasSkillsOrSpells = false;
        for (let i = 1; i <= 9; i++) {
            if (data[`monster_spell${i}`]) {
                if (!hasSkillsOrSpells) {
                    preview += `\nSkills/Spells:\n`;
                    hasSkillsOrSpells = true;
                }
                preview += `  ${data[`monster_spell${i}`]}\n`;
            }
        }
    } else {
        // Character preview (existing code)
        if (data.name) preview += `Name: ${data.name}\n`;
        if (data.occupation) preview += `Occupation: ${data.occupation}\n`;
        if (data.age) preview += `Age: ${data.age}\n`;

        preview += '\nStatistics:\n';
        const statFields = ['str', 'dex', 'int', 'con', 'app', 'pow', 'siz', 'san', 'edu'];
        for (const field of statFields) {
            if (data[field] !== undefined) {
                preview += `  ${field.toUpperCase()}: ${data[field]}\n`;
            }
        }

        if (data.hitPoints) preview += `  Hit Points: ${data.hitPoints}\n`;
        if (data.damageBonus) preview += `  Damage Bonus: ${data.damageBonus}\n`;

        if (data.weapons && data.weapons.length > 0) {
            preview += '\nWeapons:\n';
            data.weapons.forEach(w => {
                preview += `  ${w.name}: ${w.skill}\n`;
            });
        }

        if (data.skills && data.skills.length > 0) {
            preview += `\nSkills (${data.skills.length} found):\n`;
            data.skills.slice(0, 10).forEach(s => {
                preview += `  ${s.name}: ${s.value}\n`;
            });
            if (data.skills.length > 10) {
                preview += `  ... and ${data.skills.length - 10} more\n`;
            }
        }

        // 1990s-specific: Languages
        if (data.languages && data.languages.length > 0) {
            preview += `\nLanguages (${data.languages.length} found):\n`;
            data.languages.forEach(lang => {
                preview += `  ${lang.name}: ${lang.value}\n`;
            });
        }

        // 1990s-specific: Spells
        if (data.spells && data.spells.length > 0) {
            preview += `\nSpells (${data.spells.length} found):\n`;
            data.spells.slice(0, 5).forEach(spell => {
                preview += `  ${spell}\n`;
            });
            if (data.spells.length > 5) {
                preview += `  ... and ${data.spells.length - 5} more\n`;
            }
        }

        // 1990s-specific: HP (shown separately from stats)
        if (data.hp) {
            preview += `  Hit Points: ${data.hp}\n`;
        }
    }

    if (!preview) {
        preview = 'No data could be extracted from the text.\nPlease check the format.';
    }

    previewContent.textContent = preview;
    previewDiv.style.display = 'block';
}

// Apply the import
async function confirmImport() {
    const textarea = document.getElementById('importTextArea');
    const mergeMode = document.getElementById('importMergeMode').checked;

    const text = textarea.value.trim();
    if (!text) {
        showCustomAlert('Please paste text first', {
            title: 'No Text',
            type: 'warning',
            icon: '📋'
        });
        return;
    }

    const isMonster = isMonsterSheetActive();
    const is1990s = document.body.classList.contains('system-coc-1990s');
    const isMultiChar = is1990s && isMultiCharacterFormat(text);

    // Handle multi-character import for 1990s
    if (isMultiChar) {
        const multiCharData = parseMultiCharacter1990s(text);
        if (multiCharData.length === 0) {
            showCustomAlert('Could not parse any characters from the text.', {
                title: 'Import Failed',
                type: 'error',
                icon: '❌'
            });
            return;
        }

        const confirmed = await showCustomConfirm(
            `This will create ${multiCharData.length} new characters:\n${multiCharData.map(c => '• ' + c.name).join('\n')}\n\nContinue?`,
            {
                title: 'Import Multiple Characters',
                type: 'info',
                icon: '👥',
                confirmText: 'Import All',
                cancelText: 'Cancel'
            }
        );
        if (!confirmed) return;

        // Create all characters
        const characters = getAllCharacters();
        const createdNames = [];

        for (const charData of multiCharData) {
            const newChar = {
                id: generateCharacterID(),
                name: charData.name,
                created: Date.now(),
                lastModified: Date.now(),
                data: {
                    name: charData.name  // Also store name in data for form
                },
                portrait: null,
                system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
            };

            // Apply stats
            const statFields = ['str', 'con', 'siz', 'dex', 'app', 'int', 'pow', 'edu', 'san'];
            for (const field of statFields) {
                if (charData[field] !== undefined) {
                    newChar.data[field] = charData[field];
                }
            }

            // Calculate derived stats for each character (Idea, Luck, Know)
            const intVal = parseInt(charData.int) || 0;
            const powVal = parseInt(charData.pow) || 0;
            const eduVal = parseInt(charData.edu) || 0;
            const strVal = parseInt(charData.str) || 0;
            const sizVal = parseInt(charData.siz) || 0;
            if (intVal > 0) newChar.data.idea = intVal * 5;
            if (powVal > 0) newChar.data.luck = powVal * 5;
            if (eduVal > 0) newChar.data.know = eduVal * 5;

            // Calculate damage bonus if not provided (1990s format without leading +)
            if (!charData.damageBonus && strVal > 0 && sizVal > 0) {
                const total = strVal + sizVal;
                let db;
                if (total <= 12) db = '-1D6';
                else if (total <= 16) db = '-1D4';
                else if (total <= 24) db = '0';
                else if (total <= 32) db = '1D4';
                else if (total <= 40) db = '1D6';
                else if (total <= 56) db = '2D6';
                else if (total <= 72) db = '3D6';
                else if (total <= 88) db = '4D6';
                else {
                    const extraDice = Math.ceil((total - 40) / 16);
                    db = `${extraDice}D6`;
                }
                newChar.data.damageBonus = db;
            }

            // Apply HP (stored in data, will be used for checkboxes)
            if (charData.hp !== undefined) {
                newChar.data.hp = charData.hp;
                // Set HP checkboxes - check boxes up to HP value
                for (let i = 1; i <= charData.hp; i++) {
                    newChar.data[`hp_${i}`] = true;
                }
            }

            // Apply MP from POW (set checkboxes)
            if (charData.mp !== undefined) {
                // Set MP checkboxes - check boxes up to POW value
                for (let i = 1; i <= charData.mp; i++) {
                    newChar.data[`mp_${i}`] = true;
                }
            }

            // Apply damage bonus
            if (charData.damageBonus) {
                newChar.data.damageBonus = charData.damageBonus;
            }

            // Apply weapons (map to 1990s weapon slots)
            // 1990s has fixed weapons 1-4: Fist/Punch, Head Butt, Kick, Grapple
            if (charData.weapons && charData.weapons.length > 0) {
                // Fixed weapon slot mapping for 1990s
                const fixedWeaponSlots = {
                    'fist': 1, 'punch': 1, 'fist/punch': 1,
                    'head butt': 2, 'headbutt': 2, 'head': 2,
                    'kick': 3,
                    'grapple': 4
                };

                let meleeSlot = 5; // Start at slot 5 for custom melee weapons
                let firearmSlot = 11; // Start at slot 11 for firearms

                for (const weapon of charData.weapons) {
                    const nameLower = weapon.name.toLowerCase().trim();
                    const isFirearm = /gun|pistol|rifle|shotgun|auto|revolver|submachine|mp5|glock|beretta/i.test(nameLower);

                    // Check if it's a fixed weapon (slots 1-4)
                    const fixedSlot = fixedWeaponSlots[nameLower];
                    if (fixedSlot) {
                        // Fixed weapons only have attack value, no name field
                        newChar.data[`weapon${fixedSlot}_attack`] = weapon.skill.replace('%', '');
                        if (weapon.damage) newChar.data[`weapon${fixedSlot}_damage`] = weapon.damage;
                    } else if (isFirearm && firearmSlot <= 19) {
                        newChar.data[`weapon${firearmSlot}_name`] = weapon.name;
                        newChar.data[`weapon${firearmSlot}_attack`] = weapon.skill.replace('%', '');
                        if (weapon.damage) newChar.data[`weapon${firearmSlot}_damage`] = weapon.damage;
                        firearmSlot++;
                    } else if (!isFirearm && meleeSlot <= 9) {
                        newChar.data[`weapon${meleeSlot}_name`] = weapon.name;
                        newChar.data[`weapon${meleeSlot}_attack`] = weapon.skill.replace('%', '');
                        if (weapon.damage) newChar.data[`weapon${meleeSlot}_damage`] = weapon.damage;
                        meleeSlot++;
                    }
                }
            }

            // Apply skills with expanded mapping
            if (charData.skills && charData.skills.length > 0) {
                // Map skills to 1990s skill fields - field IDs match element-positions.js
                const skillFieldMap = {
                    'accounting': 'skill_accounting',
                    'anthropology': 'skill_anthropology',
                    'archaeology': 'skill_archaeology',
                    'art': 'skill_artCraft',
                    'art/craft': 'skill_artCraft',
                    'craft': 'skill_artCraft',
                    'astronomy': 'skill_astronomy',
                    'bargain': 'skill_bargain',
                    'biology': 'skill_biology',
                    'chemistry': 'skill_chemistry',
                    'climb': 'skill_climb',
                    'computer use': 'skill_computerUse',
                    'conceal': 'skill_conceal',
                    'credit rating': 'skill_creditRating',
                    'cthulhu mythos': 'skill_cthulhuMythos',
                    'disguise': 'skill_disguise',
                    'dodge': 'skill_dodge',
                    'drive auto': 'skill_driveAuto',
                    'drive': 'skill_driveAuto',
                    'electrical repair': 'skill_electricalRepair',
                    'electronics': 'skill_electronics',
                    'fast talk': 'skill_fastTalk',
                    'first aid': 'skill_firstAid',
                    'geology': 'skill_geology',
                    'hide': 'skill_hide',
                    'history': 'skill_history',
                    'jump': 'skill_jump',
                    'law': 'skill_law',
                    'library use': 'skill_libraryUse',
                    'listen': 'skill_listen',
                    'locksmith': 'skill_locksmith',
                    'martial arts': 'skill_martialArts',
                    'mechanical repair': 'skill_mechanicalRepair',
                    'medicine': 'skill_medicine',
                    'natural history': 'skill_naturalHistory',
                    'navigate': 'skill_navigate',
                    'occult': 'skill_occult',
                    'operate heavy machine': 'skill_operateHeavyMachine',
                    'operate heavy machinery': 'skill_operateHeavyMachine',
                    'other language': 'skill_languageOther',
                    'language other': 'skill_languageOther',
                    'own language': 'skill_languageOwn',
                    'language own': 'skill_languageOwn',
                    'persuade': 'skill_persuade',
                    'pharmacy': 'skill_pharmacy',
                    'photography': 'skill_photography',
                    'physics': 'skill_physics',
                    'pilot': 'skill_pilot',
                    // 1890s-specific skills
                    'drive carriage': 'skill_driveCarriage',
                    'pilot balloon': 'skill_pilotBalloon',
                    'pilot boat': 'skill_pilotBoat',
                    'psychoanalysis': 'skill_psychoanalysis',
                    'psychology': 'skill_psychology',
                    'ride': 'skill_ride',
                    'sneak': 'skill_sneak',
                    'spot hidden': 'skill_spotHidden',
                    'swim': 'skill_swim',
                    'throw': 'skill_throw',
                    'track': 'skill_track',
                    // Weapon skills
                    'axe': 'skill_axe',
                    'blackjack': 'skill_blackjack',
                    'club': 'skill_club',
                    'knife': 'skill_knife',
                    'sabre': 'skill_sabre',
                    'sword': 'skill_sword',
                    'handgun': 'skill_handgun',
                    'machine gun': 'skill_machineGun',
                    'rifle': 'skill_rifle',
                    'shotgun': 'skill_shotgun',
                    'smg': 'skill_smg',
                    'submachine gun': 'skill_smg'
                };

                // 1990s sheet uses custom slots 0-7
                let customSlot = 0;
                for (const skill of charData.skills) {
                    const skillLower = skill.name.toLowerCase();
                    const fieldId = skillFieldMap[skillLower];

                    if (fieldId) {
                        newChar.data[fieldId] = skill.value.replace('%', '');
                    } else if (customSlot <= 7) {
                        // Custom skill slots in 1990s are skill_custom0 through skill_custom7
                        newChar.data[`skill_custom${customSlot}_name`] = skill.name;
                        newChar.data[`skill_custom${customSlot}`] = skill.value.replace('%', '');
                        customSlot++;
                    }
                }
            }

            characters.push(newChar);
            createdNames.push(charData.shortName || charData.name);
        }

        saveAllCharacters(characters);

        // Load the first character
        setCurrentCharacterID(characters[characters.length - multiCharData.length].id);
        loadCharacter(characters[characters.length - multiCharData.length].id);
        updateCharacterSelect();

        // Calculate derived stats (Idea, Luck, Know, Damage Bonus)
        if (typeof window.updateDerivedStatsFromRuleset === 'function') {
            window.updateDerivedStatsFromRuleset();
        }

        closeImportTextModal();

        showCustomAlert(`Created ${createdNames.length} characters:\n${createdNames.join(', ')}`, {
            title: 'Multi-Character Import Complete',
            type: 'success',
            icon: '👥'
        });
        return;
    }

    // Select appropriate parser based on current mode
    let data;
    if (isMonster) {
        data = await parseMonsterText(text);
    } else if (is1990s) {
        data = parse1990sCharacterText(text);
    } else {
        data = parseCharacterText(text);
    }

    // Handle monster import
    if (isMonster) {
        // Create new monster if not in merge mode
        if (!mergeMode) {
            const confirmed = await showCustomConfirm('This will create a new monster from the imported text. Continue?', {
                title: 'Import Monster',
                type: 'info',
                icon: '👹',
                confirmText: 'Import',
                cancelText: 'Cancel'
            });
            if (!confirmed) {
                return;
            }
            // Create new monster
            const uniqueName = generateUniqueMonsterName();
            const newMonster = {
                id: generateCharacterID(),
                name: data.monster_type || uniqueName,
                created: Date.now(),
                lastModified: Date.now(),
                data: { monster_type: data.monster_type || uniqueName, _sheetType: 'monster' },
                portrait: null,
                sheetType: 'monster',
                system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
            };

            const characters = getAllCharacters();
            characters.push(newMonster);
            saveAllCharacters(characters);

            setCurrentCharacterID(newMonster.id);
            loadCharacter(newMonster.id);
            updateMonsterTypeDropdown();

            await new Promise(resolve => setTimeout(resolve, 200));
        }

        // Clear all monster form fields first
        const monsterFields = [
            'monster_str', 'monster_con', 'monster_siz', 'monster_int', 'monster_pow', 'monster_dex',
            'monster_hp_stat', 'monster_edu', 'monster_move', 'monster_move2', 'monster_move3',
            'monster_type', 'monster_san_loss', 'monster_armor'
        ];

        for (const field of monsterFields) {
            const fieldElem = document.getElementById(field);
            if (fieldElem) fieldElem.value = '';
        }

        // Clear all HP checkboxes
        for (let i = 1; i <= 149; i++) {
            const checkbox = document.getElementById(`monster_hp_${i}`);
            if (checkbox) checkbox.checked = false;
        }

        // Clear all MP checkboxes
        for (let i = 1; i <= 35; i++) {
            const checkbox = document.getElementById(`monster_mp_${i}`);
            if (checkbox) checkbox.checked = false;
        }

        // Clear all weapons
        for (let i = 1; i <= 3; i++) {
            const nameField = document.getElementById(`monster_weapon${i}_name`);
            const attackField = document.getElementById(`monster_weapon${i}_attack`);
            const parryField = document.getElementById(`monster_weapon${i}_parry`);
            const damageField = document.getElementById(`monster_weapon${i}_damage`);
            const hpField = document.getElementById(`monster_weapon${i}_hp`);

            if (nameField) nameField.value = '';
            if (attackField) attackField.value = '';
            if (parryField) parryField.value = '';
            if (damageField) damageField.value = '';
            if (hpField) hpField.value = '';
        }

        // Clear all spells
        for (let i = 1; i <= 9; i++) {
            const spellField = document.getElementById(`monster_spell${i}`);
            if (spellField) spellField.value = '';
        }

        // Apply monster data to fields
        for (const field of monsterFields) {
            if (data[field] !== undefined) {
                const fieldElem = document.getElementById(field);
                if (fieldElem) fieldElem.value = data[field];
            }
        }

        // Set HP checkbox from imported HP value (single-select: only the HP value is checked)
        if (data.monster_hp_stat) {
            const hp = parseInt(data.monster_hp_stat);
            if (!isNaN(hp) && hp > 0 && hp <= 149) {
                const checkbox = document.getElementById(`monster_hp_${hp}`);
                if (checkbox) {
                    checkbox.checked = true;
                }
            }
        }

        // Set MP checkbox from POW value (single-select: only the POW value is checked)
        if (data.monster_pow) {
            const pow = parseInt(data.monster_pow);
            if (!isNaN(pow) && pow > 0 && pow <= 35) {
                const checkbox = document.getElementById(`monster_mp_${pow}`);
                if (checkbox) {
                    checkbox.checked = true;
                }
            }
        }

        // Apply weapons
        for (let i = 1; i <= 3; i++) {
            const name = data[`monster_weapon${i}_name`];
            const attack = data[`monster_weapon${i}_attack`];
            const damage = data[`monster_weapon${i}_damage`];

            if (name) {
                const nameField = document.getElementById(`monster_weapon${i}_name`);
                const attackField = document.getElementById(`monster_weapon${i}_attack`);
                const damageField = document.getElementById(`monster_weapon${i}_damage`);

                if (nameField) nameField.value = name;
                if (attackField) attackField.value = attack || '';
                if (damageField) damageField.value = damage || '';
            }
        }

        // Apply spells
        for (let i = 1; i <= 9; i++) {
            const spell = data[`monster_spell${i}`];
            if (spell) {
                const spellField = document.getElementById(`monster_spell${i}`);
                if (spellField) spellField.value = spell;
            }
        }

        // Auto-save
        autoSave();

        // Update dropdown
        if (!mergeMode) {
            await new Promise(resolve => setTimeout(resolve, 600));
            updateMonsterTypeDropdown();
        }

        // Close modal
        closeImportTextModal();

        // Show success message
        const importedItems = [];
        if (data.monster_type) importedItems.push('name');
        if (data.monster_str || data.monster_con || data.monster_siz) importedItems.push('statistics');
        let weaponCount = 0;
        for (let i = 1; i <= 3; i++) {
            if (data[`monster_weapon${i}_name`]) weaponCount++;
        }
        if (weaponCount > 0) importedItems.push(`${weaponCount} weapons`);
        if (data.monster_armor) importedItems.push('armor');
        if (data.monster_san_loss) importedItems.push('SAN loss');

        showCustomAlert(`Imported: ${importedItems.join(', ')}`, {
            title: 'Monster Import Successful',
            type: 'success',
            icon: '👹'
        });
        return;
    }

    // Handle character import (existing code)
    // Create new character if not in merge mode
    if (!mergeMode) {
        const confirmed = await showCustomConfirm('This will create a new character from the imported text. Continue?', {
            title: 'Import Character',
            type: 'info',
            icon: '📋',
            confirmText: 'Import',
            cancelText: 'Cancel'
        });
        if (!confirmed) {
            return;
        }
        // Create new character without alert
        await createNewCharacterSilent();

        // Give the UI time to load the character
        await new Promise(resolve => setTimeout(resolve, 200));
    }

    // Apply basic data
    if (data.name) {
        const nameField = document.getElementById('name');
        if (nameField) {
            nameField.value = data.name;
            // Trigger change event to update character name immediately
            nameField.dispatchEvent(new Event('input', { bubbles: true }));
        }
        // Also set the back page name field for 1990s sheet
        const nameBackField = document.getElementById('investigatorNameBack');
        if (nameBackField) {
            nameBackField.value = data.name;
        }
    }

    if (data.occupation) {
        const occField = document.getElementById('occupation');
        if (occField) occField.value = data.occupation;
    }

    if (data.age) {
        const ageField = document.getElementById('age');
        if (ageField) ageField.value = data.age;
    }

    // Apply statistics
    const statFields = ['str', 'dex', 'int', 'con', 'app', 'pow', 'siz', 'san', 'edu'];
    for (const field of statFields) {
        if (data[field] !== undefined) {
            const fieldElem = document.getElementById(field);
            if (fieldElem) fieldElem.value = data[field];
        }
    }

    // 7e-specific: Set defaults for HP, MP, SAN, and Luck if not specified
    const is7eImport = document.body.classList.contains('system-coc-7e') ||
                       document.body.classList.contains('system-coc-7e-1920') ||
                       document.body.classList.contains('system-coc-7e-modern');

    if (is7eImport) {
        const conVal = parseInt(data.con) || 0;
        const sizVal = parseInt(data.siz) || 0;
        const powVal = parseInt(data.pow) || 0;

        // Calculate max HP = (CON + SIZ) / 10
        const maxHpVal = Math.floor((conVal + sizVal) / 10);
        // Calculate max MP = POW / 5
        const maxMpVal = Math.floor(powVal / 5);

        // Set maxHp field
        const maxHpField = document.getElementById('maxHp');
        if (maxHpField && maxHpVal > 0) {
            maxHpField.value = maxHpVal;
        }

        // Set maxMp field
        const maxMpField = document.getElementById('maxMp');
        if (maxMpField && maxMpVal > 0) {
            maxMpField.value = maxMpVal;
        }

        // Helper to uncheck all checkboxes in a range
        const uncheckAllInRange = (prefix, minVal, maxVal) => {
            for (let i = minVal; i <= maxVal; i++) {
                const cb = document.getElementById(`${prefix}${i}`);
                if (cb) cb.checked = false;
            }
        };

        // If HP not specified in import, set HP checkbox to maxHP (fully healed)
        if (!data.hitPoints && maxHpVal > 0) {
            // Uncheck all HP checkboxes first (7e has hp_0 to hp_37)
            uncheckAllInRange('hp_', 0, 37);
            // Also handle negative HP boxes if they exist
            const hpMinus1 = document.getElementById('hp_minus1');
            const hpMinus2 = document.getElementById('hp_minus2');
            if (hpMinus1) hpMinus1.checked = false;
            if (hpMinus2) hpMinus2.checked = false;

            // Now check only the single box at maxHP value
            const hpId = maxHpVal < 0 ? `hp_minus${Math.abs(maxHpVal)}` : `hp_${maxHpVal}`;
            const hpCheckbox = document.getElementById(hpId);
            if (hpCheckbox) {
                hpCheckbox.checked = true;
            }
        }

        // If MP not specified in import, set MP checkbox to maxMP (fully restored)
        if (maxMpVal > 0) {
            // Uncheck all MP checkboxes first (7e has mp_0 to mp_24)
            uncheckAllInRange('mp_', 0, 37);

            // Now check only the single box at maxMP value
            const mpCheckbox = document.getElementById(`mp_${maxMpVal}`);
            if (mpCheckbox) {
                mpCheckbox.checked = true;
            }
        }

        // Set sanity checkbox - either from imported SAN value or default to POW
        // Uncheck all sanity checkboxes first (sanity_0 to sanity_99)
        uncheckAllInRange('sanity_', 0, 99);

        if (data.san) {
            // SAN was specified in import - set checkbox to that value
            const sanVal = parseInt(data.san) || 0;
            if (sanVal > 0) {
                const sanCheckbox = document.getElementById(`sanity_${sanVal}`);
                if (sanCheckbox) {
                    sanCheckbox.checked = true;
                }
            }
        } else if (powVal > 0) {
            // SAN not specified - default to POW
            const sanField = document.getElementById('san');
            if (sanField) {
                sanField.value = powVal;
            }
            // Set sanity checkbox at POW value (7e uses sanity_ prefix)
            const sanCheckbox = document.getElementById(`sanity_${powVal}`);
            if (sanCheckbox) {
                sanCheckbox.checked = true;
            }
        }

        // Set luck checkbox - either from imported Luck value or default to POW
        // Uncheck all luck checkboxes first (luck_0 to luck_99)
        uncheckAllInRange('luck_', 0, 99);

        if (data.luck !== undefined) {
            // Luck was specified in import - set checkbox to that value
            const luckVal = parseInt(data.luck) || 0;
            if (luckVal > 0) {
                const luckCheckbox = document.getElementById(`luck_${luckVal}`);
                if (luckCheckbox) {
                    luckCheckbox.checked = true;
                }
            }
        } else if (powVal > 0) {
            // Luck not specified - default to POW
            const luckField = document.getElementById('luck');
            if (luckField) {
                luckField.value = powVal;
            }
            // Set luck checkbox at POW value
            const luckCheckbox = document.getElementById(`luck_${powVal}`);
            if (luckCheckbox) {
                luckCheckbox.checked = true;
            }
        }
    }

    // Clear all weapon fields first to prevent duplicates from previous character
    if (is1990s) {
        // 1990s has melee weapons 5-9 and firearms 11-19 with name fields
        // Weapons 1-4 have fixed names (Fist/Punch, Head Butt, Kick, Grapple)
        for (let i = 1; i <= 9; i++) {
            const attackField = document.getElementById(`weapon${i}_attack`);
            const damageField = document.getElementById(`weapon${i}_damage`);
            const attacksField = document.getElementById(`weapon${i}_attacks`);
            const hpField = document.getElementById(`weapon${i}_hp`);
            if (attackField) attackField.value = '';
            if (damageField) damageField.value = '';
            if (attacksField) attacksField.value = '';
            if (hpField) hpField.value = '';
            if (i >= 5) {
                const nameField = document.getElementById(`weapon${i}_name`);
                if (nameField) nameField.value = '';
            }
        }
        for (let i = 11; i <= 19; i++) {
            const nameField = document.getElementById(`weapon${i}_name`);
            const attackField = document.getElementById(`weapon${i}_attack`);
            const damageField = document.getElementById(`weapon${i}_damage`);
            const rangeField = document.getElementById(`weapon${i}_range`);
            const attacksField = document.getElementById(`weapon${i}_attacks`);
            const shotsField = document.getElementById(`weapon${i}_shots`);
            const malfField = document.getElementById(`weapon${i}_malf`);
            const hpField = document.getElementById(`weapon${i}_hp`);
            if (nameField) nameField.value = '';
            if (attackField) attackField.value = '';
            if (damageField) damageField.value = '';
            if (rangeField) rangeField.value = '';
            if (attacksField) attacksField.value = '';
            if (shotsField) shotsField.value = '';
            if (malfField) malfField.value = '';
            if (hpField) hpField.value = '';
        }
    } else {
        for (let i = 1; i <= 6; i++) {
            const nameField = document.getElementById(`weapon${i}_name`);
            const shotsField = document.getElementById(`weapon${i}_shots`);
            const attackField = document.getElementById(`weapon${i}_attack`);
            const impaleField = document.getElementById(`weapon${i}_impale`);
            const damageField = document.getElementById(`weapon${i}_damage`);
            const hpField = document.getElementById(`weapon${i}_hp`);
            const ammoField = document.getElementById(`weapon${i}_ammo`);

            if (nameField) nameField.value = '';
            if (shotsField) shotsField.value = '';
            if (attackField) attackField.value = '';
            if (impaleField) impaleField.value = '';
            if (damageField) damageField.value = '';
            if (hpField) hpField.value = '';
            if (ammoField) ammoField.value = '';
        }
    }

    // Apply weapons
    if (data.weapons && data.weapons.length > 0) {
        // Remove duplicates by weapon name (case-insensitive)
        const uniqueWeapons = [];
        const seenWeaponNames = new Set();

        for (const weapon of data.weapons) {
            const nameLower = weapon.name.toLowerCase();
            if (!seenWeaponNames.has(nameLower)) {
                uniqueWeapons.push(weapon);
                seenWeaponNames.add(nameLower);
            }
        }

        if (is1990s) {
            // 1990s weapon layout: melee weapons 1-9, firearms 11-19
            // Fixed names for 1-4, custom names for 5-9 and 11-19
            const fixedWeaponSlots = {
                'fist/punch': 1, 'fist': 1, 'punch': 1,
                'head butt': 2, 'headbutt': 2,
                'kick': 3,
                'grapple': 4
            };

            // Classify weapons as melee (5-9) or firearms (11-19)
            const meleeWeapons = [];
            const firearmWeapons = [];
            const firearmKeywords = ['pistol', 'revolver', 'rifle', 'shotgun', 'automatic', 'auto', 'smg', 'machine gun', 'mm', 'gauge', 'derringer', '.22', '.25', '.32', '.38', '.45', '10mm', '9mm'];

            for (const weapon of uniqueWeapons) {
                const nameLower = weapon.name.toLowerCase();

                // Check if it's a fixed weapon slot
                if (fixedWeaponSlots[nameLower]) {
                    const slot = fixedWeaponSlots[nameLower];
                    const attackField = document.getElementById(`weapon${slot}_attack`);
                    const attacksField = document.getElementById(`weapon${slot}_attacks`);
                    const damageField = document.getElementById(`weapon${slot}_damage`);
                    if (attackField) attackField.value = weapon.skill.replace('%', '');
                    if (attacksField && weapon.attacks) attacksField.value = weapon.attacks;
                    if (damageField && weapon.damage) damageField.value = weapon.damage;
                } else if (firearmKeywords.some(kw => nameLower.includes(kw))) {
                    firearmWeapons.push(weapon);
                } else {
                    meleeWeapons.push(weapon);
                }
            }

            // Apply melee weapons to slots 5-9
            meleeWeapons.slice(0, 5).forEach((weapon, index) => {
                const slot = index + 5;
                const nameField = document.getElementById(`weapon${slot}_name`);
                const attackField = document.getElementById(`weapon${slot}_attack`);
                const attacksField = document.getElementById(`weapon${slot}_attacks`);
                const damageField = document.getElementById(`weapon${slot}_damage`);
                if (attackField) attackField.value = weapon.skill.replace('%', '');
                if (attacksField && weapon.attacks) attacksField.value = weapon.attacks;
                if (damageField && weapon.damage) damageField.value = weapon.damage;
                if (nameField) nameField.value = weapon.name;
            });

            // Apply firearms to slots 11-19
            firearmWeapons.slice(0, 9).forEach((weapon, index) => {
                const slot = index + 11;
                const nameField = document.getElementById(`weapon${slot}_name`);
                const attackField = document.getElementById(`weapon${slot}_attack`);
                const attacksField = document.getElementById(`weapon${slot}_attacks`);
                const damageField = document.getElementById(`weapon${slot}_damage`);
                if (attackField) attackField.value = weapon.skill.replace('%', '');
                if (attacksField && weapon.attacks) attacksField.value = weapon.attacks;
                if (damageField && weapon.damage) damageField.value = weapon.damage;
                if (nameField) nameField.value = weapon.name;
            });
            // Note: Default values for weapons 1-4 are filled in after this block
        } else {
            // Standard weapon application (limit to 6 slots)
            // IMPORTANT: Set attack and damage BEFORE name so auto-fill doesn't overwrite them
            uniqueWeapons.slice(0, 6).forEach((weapon, index) => {
                const weaponNum = index + 1;
                const nameField = document.getElementById(`weapon${weaponNum}_name`);
                const attackField = document.getElementById(`weapon${weaponNum}_attack`);
                const damageField = document.getElementById(`weapon${weaponNum}_damage`);

                // Set attack first
                if (attackField) attackField.value = weapon.skill;
                // Set damage if present in import
                if (damageField && weapon.damage) damageField.value = weapon.damage;
                // Then set name (this triggers auto-fill which won't overwrite attack/damage if already set)
                if (nameField) {
                    nameField.value = weapon.name;
                    // Manually trigger auto-fill to get database stats (for non-imported fields)
                    handleWeaponSelection(weaponNum);
                }
            });
        }
    }

    // For 1990s, always fill in default values for fixed weapons 1-4 if not already set
    // This runs even if no weapons were parsed from import (e.g., "Weapons: energy and natural wit")
    if (is1990s) {
        const fixedWeaponDefaults = {
            1: { attack: '50', attacks: '1', damage: '1d3+db', hp: '-' },  // Fist/Punch
            2: { attack: '10', attacks: '1', damage: '1d4+db', hp: '-' },  // Head Butt
            3: { attack: '25', attacks: '1', damage: '1d6+db', hp: '-' },  // Kick
            4: { attack: '25', attacks: '1', damage: 'special', hp: '-' }  // Grapple
        };
        for (let slot = 1; slot <= 4; slot++) {
            const defaults = fixedWeaponDefaults[slot];
            const attackField = document.getElementById(`weapon${slot}_attack`);
            const attacksField = document.getElementById(`weapon${slot}_attacks`);
            const damageField = document.getElementById(`weapon${slot}_damage`);
            const hpField = document.getElementById(`weapon${slot}_hp`);

            if (attackField && !attackField.value) attackField.value = defaults.attack;
            if (attacksField && !attacksField.value) attacksField.value = defaults.attacks;
            if (damageField && !damageField.value) damageField.value = defaults.damage;
            if (hpField && !hpField.value) hpField.value = defaults.hp;
        }
    }

    // Check if this is a 7e system (needed for combat skills and skill handling)
    const is7eSystem = document.body.classList.contains('system-coc-7e') ||
                       document.body.classList.contains('system-coc-7e-1920') ||
                       document.body.classList.contains('system-coc-7e-modern');

    // Apply 7e combat skills (Fighting/Firearms) - set skills AND add weapons
    // Must be outside skills block since combat skills are parsed separately
    if (is7eSystem && data.combatSkills && data.combatSkills.length > 0) {
        // Track weapon slots for 7e (typically weapon1-weapon5 or more)
        let next7eWeaponSlot = 1;
        const max7eWeaponSlots = 8;

        // Find next available weapon slot
        const getNext7eWeaponSlot = () => {
            while (next7eWeaponSlot <= max7eWeaponSlots) {
                const nameField = document.getElementById(`weapon${next7eWeaponSlot}_name`);
                if (nameField && !nameField.value) {
                    return next7eWeaponSlot++;
                }
                next7eWeaponSlot++;
            }
            return -1; // No more slots
        };

        data.combatSkills.forEach(combat => {
            if (combat.type === 'fighting') {
                // Fighting (Brawl) -> skill_fighting only
                // Brawl weapon is already pre-filled on the 7e sheet
                const fightingField = document.getElementById('skill_fighting');
                if (fightingField) {
                    fightingField.value = combat.value;
                    fightingField.dispatchEvent(new Event('input', { bubbles: true }));
                    fightingField.dispatchEvent(new Event('change', { bubbles: true }));
                }
            } else if (combat.type === 'firearms') {
                // Firearms - determine if handgun or rifle based on specialization
                const specLower = combat.specialization.toLowerCase();
                // Handguns: pistol, revolver, auto, derringer, .22-.45 calibers
                const isHandgun = specLower.includes('auto') ||
                                  specLower.includes('pistol') ||
                                  specLower.includes('revolver') ||
                                  specLower.includes('derringer') ||
                                  /\.\d{2}/.test(specLower);  // .22, .32, .38, .45, etc.

                if (isHandgun) {
                    const handgunField = document.getElementById('skill_handgun');
                    if (handgunField) {
                        handgunField.value = combat.value;
                        handgunField.dispatchEvent(new Event('input', { bubbles: true }));
                        handgunField.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                } else {
                    // Rifle/Shotgun
                    const rifleField = document.getElementById('skill_rifle');
                    if (rifleField) {
                        rifleField.value = combat.value;
                        rifleField.dispatchEvent(new Event('input', { bubbles: true }));
                        rifleField.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }

                // Also add as weapon (e.g., ".22 Auto")
                const weaponSlot = getNext7eWeaponSlot();
                if (weaponSlot !== -1) {
                    const nameField = document.getElementById(`weapon${weaponSlot}_name`);
                    const attackField = document.getElementById(`weapon${weaponSlot}_attack`);
                    const halfField = document.getElementById(`weapon${weaponSlot}_half`);
                    const fifthField = document.getElementById(`weapon${weaponSlot}_fifth`);
                    const damageField = document.getElementById(`weapon${weaponSlot}_damage`);

                    if (nameField) nameField.value = combat.specialization; // ".22 Auto"
                    if (attackField) attackField.value = combat.value;
                    if (halfField) halfField.value = combat.half;
                    if (fifthField) fifthField.value = combat.fifth;
                    if (damageField && combat.damage) damageField.value = combat.damage;
                }
            } else if (combat.type === 'dodge') {
                // Dodge -> skill_dodge
                const dodgeField = document.getElementById('skill_dodge');
                if (dodgeField) {
                    dodgeField.value = combat.value;
                    dodgeField.dispatchEvent(new Event('input', { bubbles: true }));
                    dodgeField.dispatchEvent(new Event('change', { bubbles: true }));
                }
            } else if (combat.type === 'melee_weapon') {
                // Additional melee weapons (e.g., "Brass Knuckles", "Stiletto Knife")
                // These use the Fighting skill value
                const weaponSlot = getNext7eWeaponSlot();
                if (weaponSlot !== -1) {
                    const nameField = document.getElementById(`weapon${weaponSlot}_name`);
                    const attackField = document.getElementById(`weapon${weaponSlot}_attack`);
                    const halfField = document.getElementById(`weapon${weaponSlot}_half`);
                    const fifthField = document.getElementById(`weapon${weaponSlot}_fifth`);
                    const damageField = document.getElementById(`weapon${weaponSlot}_damage`);

                    if (nameField) nameField.value = combat.specialization;
                    if (attackField) attackField.value = combat.value;
                    if (halfField) halfField.value = combat.half;
                    if (fifthField) fifthField.value = combat.fifth;
                    if (damageField && combat.damage) damageField.value = combat.damage;
                }
            }
        });
    }

    // Apply skills (only if they have a value in the import)
    if (data.skills && data.skills.length > 0) {
        // Track custom skill slots used (for 1990s: custom0-custom7)
        const customSlots = ['skill_custom0', 'skill_custom1', 'skill_custom2', 'skill_custom3',
                             'skill_custom4', 'skill_custom5', 'skill_custom6', 'skill_custom7'];
        let nextCustomSlot = 0;

        // Track if Art/Craft slot has been used (1990s)
        let artCraftUsed = false;

        // Helper to find next available custom slot
        const getNextCustomSlot = () => {
            while (nextCustomSlot < customSlots.length) {
                const slotId = customSlots[nextCustomSlot];
                const slotField = document.getElementById(slotId);
                const slotNameField = document.getElementById(slotId + '_name');
                // Check if slot is empty
                if (slotField && !slotField.value && slotNameField && !slotNameField.value) {
                    return nextCustomSlot++;
                }
                nextCustomSlot++;
            }
            return -1; // No more slots
        };

        // Known languages - skip these in skills section (handled by language section)
        const knownLanguages = [
            // Common real-world languages
            'english', 'french', 'german', 'spanish', 'italian', 'portuguese', 'russian',
            'chinese', 'japanese', 'korean', 'arabic', 'latin', 'greek', 'hebrew',
            'dutch', 'polish', 'swedish', 'norwegian', 'danish', 'finnish', 'hungarian',
            'czech', 'turkish', 'hindi', 'bengali', 'persian', 'farsi', 'urdu',
            'swahili', 'egyptian', 'ancient greek', 'classical greek', 'modern greek',
            'mandarin', 'cantonese', 'vietnamese', 'thai', 'indonesian', 'malay',
            // Lovecraftian/Mythos languages
            'aklo', 'r\'lyehian', 'rlyehian', 'naacal', 'hyperborean', 'tsath-yo',
            'elder thing', 'elder script', 'mi-go', 'ghoul', 'ghoulish', 'yithian',
            'deep one', 'serpent people', 'valusian', 'cthuvian', 'pnakotic',
            'zanthu', 'eltdown', 'senzar', 'enochian', 'muvian', 'lemurian'
        ];

        // Use is7eSystem already defined above
        const is7e = is7eSystem;

        // 7e custom skill slot tracking
        let next7eCustomSlot = 0;
        const max7eCustomSlots = 15; // skill_custom0 through skill_custom14

        const getNext7eCustomSlot = () => {
            while (next7eCustomSlot < max7eCustomSlots) {
                const slotField = document.getElementById(`skill_custom${next7eCustomSlot}`);
                const slotNameField = document.getElementById(`skill_custom${next7eCustomSlot}_name`);
                // Check if slot is empty
                if (slotField && !slotField.value && slotNameField && !slotNameField.value) {
                    return next7eCustomSlot++;
                }
                next7eCustomSlot++;
            }
            return -1; // No more slots
        };

        data.skills.forEach((skill) => {
            // Skip if skill has no value or is empty/zero
            if (!skill.value || skill.value === '0%' || skill.value === '0') {
                return;
            }

            const cleanValue = skill.value.replace('%', '');
            const skillNameLower = skill.name.toLowerCase().trim();

            // Extract specialization from parentheses if present (e.g., "Language (Latin)" -> base="Language", spec="Latin")
            let baseName = skill.name;
            let specialization = skill.specialization || null;
            const parenMatch = skill.name.match(/^(.+?)\s*\(([^)]+)\)$/);
            if (parenMatch) {
                baseName = parenMatch[1].trim();
                specialization = parenMatch[2].trim();
            }
            const baseNameLower = baseName.toLowerCase();

            // 7e-specific: Handle Language skills with specialization
            if (is7e && (baseNameLower === 'language' || baseNameLower === 'other language')) {
                const langField = document.getElementById('skill_languageOther');
                const langTypeField = document.getElementById('skill_languageOther_type');
                if (langField && !langField.value) {
                    langField.value = cleanValue;
                    if (langTypeField && specialization) {
                        langTypeField.value = specialization;
                    }
                    return;
                }
            }

            // 7e-specific: Handle Science/Sciences skills with specialization
            if (is7e && (baseNameLower === 'science' || baseNameLower === 'sciences')) {
                const sciField = document.getElementById('skill_science');
                const sciTypeField = document.getElementById('skill_science_type');
                if (sciField && !sciField.value) {
                    sciField.value = cleanValue;
                    if (sciTypeField && specialization) {
                        sciTypeField.value = specialization;
                    }
                    return;
                }
            }

            // 7e-specific: Handle Art/Craft skills with specialization
            // "Art/Craft: (Dancer)" gets parsed as "Craft (Dancer)" due to / not being in pattern
            if (is7e && (baseNameLower === 'art' || baseNameLower === 'craft' || baseNameLower === 'art/craft')) {
                const artField = document.getElementById('skill_artCraft');
                const artTypeField = document.getElementById('skill_artCraft_type');
                if (artField && !artField.value) {
                    artField.value = cleanValue;
                    if (artTypeField && specialization) {
                        artTypeField.value = specialization;
                    }
                    return;
                }
                // If Art/Craft slot is full, fall through to custom slot handling below
            }

            // Skip known languages - they are handled in the languages section below
            // Only skip if skill name exactly matches a language or is formatted as a language skill
            // Don't skip skills that just contain a language name (e.g., "Mi-go Lore" should NOT be skipped)
            const isLanguageSkill = knownLanguages.some(lang => skillNameLower === lang) ||
                                    skillNameLower.startsWith('language ') ||
                                    skillNameLower.startsWith('own language') ||
                                    skillNameLower.startsWith('other language');
            if (is1990s && isLanguageSkill) {
                return;
            }

            // Special handling for Art/Craft skills in 1990s
            if (is1990s && (skillNameLower === 'art' || skillNameLower === 'craft')) {
                if (!artCraftUsed) {
                    // First Art/Craft goes to the main slot
                    const artField = document.getElementById('skill_artCraft');
                    const artTypeField = document.getElementById('skill_artCraft_type');
                    if (artField) {
                        artField.value = cleanValue;
                        if (artTypeField && skill.specialization) {
                            artTypeField.value = skill.specialization;
                        }
                        artCraftUsed = true;
                        return;
                    }
                }
                // Additional Art/Craft skills go to custom slots
                const slotIdx = getNextCustomSlot();
                if (slotIdx >= 0) {
                    const slotId = customSlots[slotIdx];
                    const slotField = document.getElementById(slotId);
                    const slotNameField = document.getElementById(slotId + '_name');
                    if (slotField) slotField.value = cleanValue;
                    if (slotNameField) {
                        const displayName = skill.specialization
                            ? `${skill.name} (${skill.specialization})`
                            : skill.name;
                        slotNameField.value = displayName;
                    }
                }
                return;
            }

            // Try to find matching skill field by name
            const skillNameId = skillNameLower.replace(/\s+/g, '_');
            let skillField = document.getElementById(`skill_${skillNameId}`);

            // Try common variations if not found
            if (!skillField) {
                // Try camelCase version
                const camelCase = skillNameLower.replace(/\s+(.)/g, (_, c) => c.toUpperCase());
                skillField = document.getElementById(`skill_${camelCase}`);
            }

            // Try matching by label text
            if (!skillField) {
                const allInputs = document.querySelectorAll('input[id^="skill_"]');
                for (const input of allInputs) {
                    const label = input.previousElementSibling;
                    if (label && label.textContent.toLowerCase().includes(skillNameLower)) {
                        skillField = input;
                        break;
                    }
                }
            }

            if (skillField) {
                skillField.value = cleanValue;
                // If skill has a specialization and there's a type field, set it
                if (specialization) {
                    const typeField = document.getElementById(skillField.id + '_type');
                    if (typeField) typeField.value = specialization;
                }
            } else if (is1990s) {
                // Skill not found - add to custom slot (1990s)
                const slotIdx = getNextCustomSlot();
                if (slotIdx >= 0) {
                    const slotId = customSlots[slotIdx];
                    const slotField = document.getElementById(slotId);
                    const slotNameField = document.getElementById(slotId + '_name');
                    if (slotField) slotField.value = cleanValue;
                    if (slotNameField) {
                        const displayName = specialization
                            ? `${baseName} (${specialization})`
                            : skill.name;
                        slotNameField.value = displayName;
                    }
                }
            } else if (is7e) {
                // Skill not found - add to custom slot (7e)
                const slotIdx = getNext7eCustomSlot();
                if (slotIdx >= 0) {
                    const slotField = document.getElementById(`skill_custom${slotIdx}`);
                    const slotNameField = document.getElementById(`skill_custom${slotIdx}_name`);
                    if (slotField) slotField.value = cleanValue;
                    if (slotNameField) {
                        // Use baseName for cleaner display (without duplicate parens)
                        const displayName = specialization
                            ? `${baseName} (${specialization})`
                            : skill.name;
                        slotNameField.value = displayName;
                    }
                }
            }
        });
    }

    // 1990s-specific: Apply languages
    if (is1990s && data.languages && data.languages.length > 0) {
        // Common real-world languages (for Own Language detection)
        const commonLanguages = [
            'english', 'french', 'german', 'spanish', 'italian', 'portuguese', 'russian',
            'chinese', 'japanese', 'korean', 'arabic', 'latin', 'greek', 'hebrew',
            'dutch', 'polish', 'swedish', 'norwegian', 'danish', 'finnish', 'hungarian',
            'czech', 'turkish', 'hindi', 'bengali', 'persian', 'farsi', 'urdu',
            'swahili', 'egyptian', 'ancient greek', 'classical greek', 'modern greek',
            'mandarin', 'cantonese', 'vietnamese', 'thai', 'indonesian', 'malay'
        ];

        // Lovecraftian/Mythos languages (prioritize for Other Language)
        const mythosLanguages = [
            'aklo', 'r\'lyehian', 'rlyehian', 'naacal', 'hyperborean', 'tsath-yo',
            'elder thing', 'elder script', 'mi-go', 'ghoul', 'ghoulish', 'yithian',
            'deep one', 'serpent people', 'valusian', 'cthuvian', 'pnakotic',
            'zanthu', 'eltdown', 'senzar', 'enochian', 'muvian', 'lemurian'
        ];

        const languages = [...data.languages];

        // Helper to check if language is a common human language
        const isCommonLanguage = (name) => {
            const lower = name.toLowerCase();
            return commonLanguages.some(lang => lower.includes(lang) || lang.includes(lower));
        };

        // Helper to check if language is a Mythos language
        const isMythosLanguage = (name) => {
            const lower = name.toLowerCase();
            return mythosLanguages.some(lang => lower.includes(lang) || lang.includes(lower));
        };

        // Find English for Own Language
        const englishIdx = languages.findIndex(l => l.name.toLowerCase() === 'english');

        if (englishIdx !== -1) {
            const english = languages.splice(englishIdx, 1)[0];
            const ownLangField = document.getElementById('skill_languageOwn');
            const ownLangTypeField = document.getElementById('skill_languageOwn_type');
            if (ownLangField) ownLangField.value = english.value.replace('%', '');
            if (ownLangTypeField) ownLangTypeField.value = 'English';
        }

        // Find the best candidate for Other Language (prioritize Mythos languages, then other non-common)
        if (languages.length > 0) {
            // Sort: Mythos languages first, then non-common, then common
            languages.sort((a, b) => {
                const aIsMythos = isMythosLanguage(a.name);
                const bIsMythos = isMythosLanguage(b.name);
                const aIsCommon = isCommonLanguage(a.name);
                const bIsCommon = isCommonLanguage(b.name);

                if (aIsMythos && !bIsMythos) return -1;
                if (!aIsMythos && bIsMythos) return 1;
                if (!aIsCommon && bIsCommon) return -1;
                if (aIsCommon && !bIsCommon) return 1;
                return 0;
            });

            const firstOther = languages.shift();
            const otherLangField = document.getElementById('skill_languageOther');
            const otherLangTypeField = document.getElementById('skill_languageOther_type');
            if (otherLangField) otherLangField.value = firstOther.value.replace('%', '');
            if (otherLangTypeField) otherLangTypeField.value = firstOther.name;

            // Additional languages can go to custom slots
            const customSlots = ['skill_custom1', 'skill_custom2', 'skill_custom3', 'skill_custom4', 'skill_custom5', 'skill_custom6', 'skill_custom7'];
            let customIdx = 0;

            for (const lang of languages) {
                // Find next empty custom slot
                while (customIdx < customSlots.length) {
                    const slotField = document.getElementById(customSlots[customIdx]);
                    const slotNameField = document.getElementById(customSlots[customIdx] + '_name');
                    if (slotField && !slotField.value && slotNameField && !slotNameField.value) {
                        break;
                    }
                    customIdx++;
                }

                if (customIdx >= customSlots.length) break;

                const customField = document.getElementById(customSlots[customIdx]);
                const customNameField = document.getElementById(customSlots[customIdx] + '_name');
                if (customField) customField.value = lang.value.replace('%', '');
                if (customNameField) customNameField.value = `Language (${lang.name})`;
                customIdx++;
            }
        }
    }

    // 1990s-specific: Apply spells
    if (is1990s && data.spells && data.spells.length > 0) {
        const spellsField = document.getElementById('spells1990s');
        if (spellsField) {
            spellsField.value = data.spells.join(', ');
        }
    }

    // 1990s-specific: Set HP checkbox (only the current HP value)
    if (is1990s && data.hp) {
        const hp = parseInt(data.hp);
        if (!isNaN(hp)) {
            // 1990s HP grid starts at -2, goes to 37
            // Only check the box at the current HP value
            for (let i = -2; i <= 37; i++) {
                const checkboxId = i < 0 ? `hp_minus${Math.abs(i)}` : `hp_${i}`;
                const checkbox = document.getElementById(checkboxId);
                if (checkbox) {
                    checkbox.checked = (i === hp);
                }
            }
        }
    }

    // 1990s-specific: Set SAN checkbox (only the current SAN value)
    if (is1990s && data.san) {
        const san = parseInt(data.san);
        if (!isNaN(san)) {
            // 1990s SAN grid uses sanity_ prefix, goes from 0 to 99
            for (let i = 0; i <= 99; i++) {
                const checkbox = document.getElementById(`sanity_${i}`);
                if (checkbox) {
                    checkbox.checked = (i === san);
                }
            }
        }
    }

    // 1990s-specific: Set MP checkbox (only the current POW value)
    if (is1990s && data.pow) {
        const pow = parseInt(data.pow);
        if (!isNaN(pow)) {
            // 1990s MP grid uses mp_ prefix, starts at 0
            for (let i = 0; i <= 37; i++) {
                const checkbox = document.getElementById(`mp_${i}`);
                if (checkbox) {
                    checkbox.checked = (i === pow);
                }
            }
        }
    }

    // Clear and apply background/history to back page
    const personalHistoryField = document.getElementById('personalHistory');
    const personalHistoryTopField = document.getElementById('personalHistoryTop');
    const personalHistoryTarget = personalHistoryTopField || personalHistoryField;

    // Clear background fields first to prevent data from previous character
    if (personalHistoryField) personalHistoryField.value = '';
    if (personalHistoryTopField) personalHistoryTopField.value = '';

    // Apply new background if present
    if (data.background && personalHistoryTarget) {
        personalHistoryTarget.value = data.background;
    }

    // Trigger auto-calculations
    // Trigger auto-calculations
    updateDerivedStatsFromRuleset();

    // Set playerName to "Keeper" when importing in Keeper mode
    if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
        const playerNameField = document.getElementById('playerName');
        if (playerNameField) {
            playerNameField.value = 'Keeper';
        }
    }

    // Auto-save
    autoSave();

    // Update character select to show the new name
    if (!mergeMode && typeof updateCharacterSelect === 'function') {
        // Wait for auto-save to complete (autoSave has 500ms timeout)
        await new Promise(resolve => setTimeout(resolve, 600));
        updateCharacterSelect();
    }

    // Close modal
    closeImportTextModal();

    // Show success message
    const importedItems = [];
    if (data.name) importedItems.push('name');
    if (data.occupation) importedItems.push('occupation');
    if (Object.keys(data).filter(k => ['str', 'dex', 'int', 'con', 'app', 'pow', 'siz', 'san', 'edu'].includes(k)).length > 0) {
        importedItems.push('statistics');
    }
    if (data.weapons && data.weapons.length > 0) importedItems.push(`${data.weapons.length} weapons`);
    if (data.skills && data.skills.length > 0) importedItems.push(`${data.skills.length} skills`);
    if (data.languages && data.languages.length > 0) importedItems.push(`${data.languages.length} languages`);
    if (data.spells && data.spells.length > 0) importedItems.push(`${data.spells.length} spells`);
    if (data.hp) importedItems.push('hit points');

    showCustomAlert(`Imported: ${importedItems.join(', ')}`, {
        title: 'Import Successful',
        type: 'success',
        icon: '✅'
    });
}

// Open import text modal
function openImportTextModal() {
    const modal = document.getElementById('importTextModal');
    const isMonster = isMonsterSheetActive();

    // Update modal header
    const modalHeader = modal.querySelector('.modal-header h3');
    if (modalHeader) {
        modalHeader.textContent = isMonster ? '📝 Import Monster from Text' : '📝 Import Character from Text';
    }

    // Update textarea label
    const textareaLabel = modal.querySelector('label[style*="font-weight: bold"]');
    if (textareaLabel) {
        textareaLabel.textContent = isMonster ? 'Paste Monster Text:' : 'Paste Character Text:';
    }

    // Update placeholder
    const textarea = document.getElementById('importTextArea');
    if (isMonster) {
        textarea.placeholder = `Paste monster text here, e.g.:

PYTHON (very large snake)

Characteristics
STR 3D6+12
CON 2D6+6
SIZ 5D6
POW 3D6
DEX 2D6+6
Hit Pts: 16
Move 6

Weapon    Attack    Damage
Bite      40%       1D6
Crush     60%       2D6

ARMOR-2 point skin

SKILLS-Move Quietly 90%, Hide in Cover 75%`;
    } else {
        textarea.placeholder = `Paste character text here, e.g.:

Fiona Duncan Holmes, Entertainer, 26

Fiona's statistics are: STR 12. CON 10. SIZ 12. DEX 16. INT 16. POW 10. EDU 12. SAN 50. Hit Points 11. APP 17. Damage Bonus 0.

Weapons: Fist at 40% chance to hit, Kick at 40% chance to hit.

Skills: Credit Rating 25%, Dance 65%, Drive Automobile 40%, Fast Talk 60%, Jump 45%, Occult 10%, Oratory 30%, Pick Pocket 25%, Psychology 25%, Ride 60%, Sing 45%, Sneak 50%, Spot Hidden 55%, Swim 55%.`;
    }

    modal.style.display = 'flex';

    // Clear previous content
    textarea.value = '';
    document.getElementById('importMergeMode').checked = false;
    document.getElementById('importPreview').style.display = 'none';
}

// Close import text modal
function closeImportTextModal() {
    const modal = document.getElementById('importTextModal');
    modal.style.display = 'none';
}

var chatE2eeTrustDialogState = null;
var chatE2eeOptionsVisible = false;

function closeChatE2eeTrustDialog() {
    if (chatE2eeTrustDialogState && typeof chatE2eeTrustDialogState.cleanup === 'function') {
        chatE2eeTrustDialogState.cleanup();
    }
    chatE2eeTrustDialogState = null;
}

function formatChatE2eeTrustTimestamp(ts) {
    const value = Number(ts || 0);
    if (!value) return 'Never';
    try {
        return new Date(value).toLocaleString();
    } catch (error) {
        return 'Unknown';
    }
}

function showChatE2eeTrustWarnings() {
    showChatE2eeTrustManager();
}

function showChatE2eeTrustManager() {
    if (!window.ChatE2EE || typeof window.ChatE2EE.getKnownPeers !== 'function') return;

    closeChatE2eeTrustDialog();

    const overlay = document.createElement('div');
    overlay.className = 'custom-dialog-overlay';
    overlay.style.zIndex = '200000';

    const dialog = document.createElement('div');
    dialog.className = 'custom-dialog';
    dialog.style.width = 'min(640px, calc(100vw - 32px))';
    dialog.style.minWidth = '420px';
    dialog.style.maxHeight = '80vh';
    dialog.style.display = 'flex';
    dialog.style.flexDirection = 'column';

    const header = document.createElement('div');
    header.className = 'custom-dialog-header info';
    header.innerHTML = '<span class="dialog-icon">#</span><h3>Chat Keys</h3>';

    const body = document.createElement('div');
    body.className = 'custom-dialog-body';
    body.style.overflowY = 'auto';

    const footer = document.createElement('div');
    footer.className = 'custom-dialog-footer';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
    closeBtn.textContent = 'Close';
    footer.appendChild(closeBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const render = () => {
        const peers = (window.ChatE2EE.getKnownPeers() || []).slice().sort((a, b) => {
            if (!!a.hasMismatch !== !!b.hasMismatch) return a.hasMismatch ? -1 : 1;
            if (!!a.isVerified !== !!b.isVerified) return a.isVerified ? 1 : -1;
            if ((b.unackedWarningCount || 0) !== (a.unackedWarningCount || 0)) {
                return (b.unackedWarningCount || 0) - (a.unackedWarningCount || 0);
            }
            if ((b.lastSeenAt || 0) !== (a.lastSeenAt || 0)) {
                return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
            }
            return String(a.alias || '').localeCompare(String(b.alias || ''));
        });
        const warnings = (typeof window.ChatE2EE.getTrustWarnings === 'function')
            ? window.ChatE2EE.getTrustWarnings().filter(w => w && !w.acked)
            : [];

        body.innerHTML = '';

        const intro = document.createElement('p');
        intro.className = 'custom-dialog-message';
        intro.style.marginBottom = '12px';
        intro.textContent = warnings.length
            ? 'Review changed chat keys below.'
            : 'Known recipients and verification status.';
        body.appendChild(intro);

        if (!peers.length) {
            const empty = document.createElement('div');
            empty.style.padding = '12px';
            empty.style.border = '1px solid rgba(127, 127, 127, 0.35)';
            empty.style.borderRadius = '8px';
            empty.style.opacity = '0.85';
            empty.textContent = 'No known chat keys yet.';
            body.appendChild(empty);
            return;
        }

        peers.forEach((peer) => {
            const card = document.createElement('div');
            card.style.border = peer.hasMismatch
                ? '1px solid rgba(255, 193, 7, 0.55)'
                : '1px solid rgba(127, 127, 127, 0.35)';
            card.style.borderRadius = '8px';
            card.style.padding = '10px 12px';
            card.style.marginBottom = '8px';
            card.style.background = peer.hasMismatch
                ? 'rgba(255, 193, 7, 0.08)'
                : 'rgba(127, 127, 127, 0.06)';

            const topRow = document.createElement('div');
            topRow.style.display = 'flex';
            topRow.style.alignItems = 'center';
            topRow.style.justifyContent = 'space-between';
            topRow.style.gap = '8px';
            topRow.style.marginBottom = '8px';

            const alias = document.createElement('strong');
            alias.textContent = peer.alias || 'Unknown';
            topRow.appendChild(alias);

            const state = document.createElement('span');
            state.style.fontSize = '11px';
            state.style.padding = '2px 6px';
            state.style.borderRadius = '999px';
            state.style.whiteSpace = 'nowrap';
            if (peer.hasMismatch) {
                state.textContent = peer.unackedWarningCount ? 'Needs review' : 'Changed';
                state.style.background = 'rgba(255, 193, 7, 0.18)';
                state.style.color = '#ffcc80';
            } else if (peer.isVerified) {
                state.textContent = 'Verified';
                state.style.background = 'rgba(76, 175, 80, 0.16)';
                state.style.color = '#a5d6a7';
            } else {
                state.textContent = 'ToFU';
                state.style.background = 'rgba(3, 169, 244, 0.16)';
                state.style.color = '#81d4fa';
            }
            topRow.appendChild(state);
            card.appendChild(topRow);

            const currentRow = document.createElement('div');
            currentRow.style.fontSize = '12px';
            currentRow.style.marginBottom = '6px';
            currentRow.innerHTML = '<strong>Current:</strong>';
            const currentValue = document.createElement('div');
            currentValue.style.fontFamily = 'Consolas, Monaco, monospace';
            currentValue.style.fontSize = '11px';
            currentValue.style.wordBreak = 'break-all';
            currentValue.style.opacity = '0.9';
            currentValue.textContent = peer.currentFingerprint || 'Unknown';
            currentRow.appendChild(currentValue);
            card.appendChild(currentRow);

            if (peer.hasMismatch || peer.trustedFingerprint) {
                const trustedRow = document.createElement('div');
                trustedRow.style.fontSize = '12px';
                trustedRow.style.marginBottom = '6px';
                trustedRow.innerHTML = '<strong>Trusted:</strong>';
                const trustedValue = document.createElement('div');
                trustedValue.style.fontFamily = 'Consolas, Monaco, monospace';
                trustedValue.style.fontSize = '11px';
                trustedValue.style.wordBreak = 'break-all';
                trustedValue.style.opacity = '0.9';
                trustedValue.textContent = peer.trustedFingerprint || 'Not set';
                trustedRow.appendChild(trustedValue);
                card.appendChild(trustedRow);
            }

            const meta = document.createElement('div');
            meta.style.fontSize = '11px';
            meta.style.opacity = '0.75';
            const signatureRaw = String(peer.signatureStatus || '').toLowerCase();
            let signatureLabel = 'Unknown';
            if (signatureRaw === 'verified' || signatureRaw === 'self') {
                signatureLabel = 'Verified';
            } else if (signatureRaw === 'legacy-unsigned') {
                signatureLabel = 'Unsigned (legacy)';
            } else if (signatureRaw) {
                signatureLabel = signatureRaw;
            }
            const identityText = peer.identityKid ? ` | Identity: ${peer.identityKid}` : '';
            const verifyLabel = peer.isVerified
                ? `Verified (${formatChatE2eeTrustTimestamp(peer.verifiedAt)})`
                : 'Not verified (TOFU)';
            const verifyCode = peer.verificationCode ? ` | Code: ${peer.verificationCode}` : '';
            meta.textContent = `Last seen: ${formatChatE2eeTrustTimestamp(peer.lastSeenAt)} | Signature: ${signatureLabel} | ${verifyLabel}${verifyCode}${identityText}`;
            card.appendChild(meta);

            const actionRow = document.createElement('div');
            actionRow.style.marginTop = '10px';
            let hasAction = false;

            if (peer.hasMismatch && typeof window.ChatE2EE.trustCurrentKey === 'function') {
                const trustBtn = document.createElement('button');
                trustBtn.type = 'button';
                trustBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
                trustBtn.style.padding = '4px 10px';
                trustBtn.style.fontSize = '12px';
                trustBtn.textContent = 'Trust Current';
                trustBtn.addEventListener('click', () => {
                    trustBtn.disabled = true;
                    try {
                        window.ChatE2EE.trustCurrentKey(peer.alias);
                        refreshChatE2eeStatusUi();
                        render();
                    } catch (error) {
                        trustBtn.disabled = false;
                        if (typeof window.showCustomAlert === 'function') {
                            window.showCustomAlert((error && error.message) ? error.message : 'Failed to trust key.', {
                                title: 'Chat Keys',
                                type: 'warning',
                                icon: '!'
                            });
                        } else {
                            alert((error && error.message) ? error.message : 'Failed to trust key.');
                        }
                    }
                });
                actionRow.appendChild(trustBtn);
                hasAction = true;
            }

            if (!peer.hasMismatch && typeof window.ChatE2EE.verifyCurrentKey === 'function') {
                const verifyBtn = document.createElement('button');
                verifyBtn.type = 'button';
                verifyBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
                verifyBtn.style.padding = '4px 10px';
                verifyBtn.style.fontSize = '12px';
                verifyBtn.style.marginLeft = hasAction ? '8px' : '0';
                verifyBtn.textContent = peer.isVerified ? 'Re-verify' : 'Verify';
                verifyBtn.addEventListener('click', () => {
                    const expectedCode = String(peer.verificationCode || '').toUpperCase();
                    const promptText = [
                        `Verify ${peer.alias || 'peer'}`,
                        '',
                        'Compare verification code out-of-band (voice/other channel).',
                        `Expected code: ${expectedCode || '(missing)'}`,
                        '',
                        'Type the code to confirm:'
                    ].join('\n');
                    const entered = prompt(promptText, '');
                    if (entered === null) return;
                    if ((entered || '').trim().toUpperCase() !== expectedCode) {
                        if (typeof window.showCustomAlert === 'function') {
                            window.showCustomAlert('Verification code mismatch.', {
                                title: 'Chat Keys',
                                type: 'warning',
                                icon: '!'
                            });
                        } else {
                            alert('Verification code mismatch.');
                        }
                        return;
                    }
                    try {
                        window.ChatE2EE.verifyCurrentKey(peer.alias, { method: 'code-confirm' });
                        refreshChatE2eeStatusUi();
                        render();
                    } catch (error) {
                        if (typeof window.showCustomAlert === 'function') {
                            window.showCustomAlert((error && error.message) ? error.message : 'Failed to verify key.', {
                                title: 'Chat Keys',
                                type: 'warning',
                                icon: '!'
                            });
                        } else {
                            alert((error && error.message) ? error.message : 'Failed to verify key.');
                        }
                    }
                });
                actionRow.appendChild(verifyBtn);
                hasAction = true;
            }

            if (hasAction) {
                card.appendChild(actionRow);
            }

            body.appendChild(card);
        });
    };

    const onKeyDown = (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        closeChatE2eeTrustDialog();
    };
    const onOverlayClick = (event) => {
        if (event.target !== overlay) return;
        closeChatE2eeTrustDialog();
    };

    closeBtn.addEventListener('click', () => {
        closeChatE2eeTrustDialog();
    });
    overlay.addEventListener('click', onOverlayClick);
    document.addEventListener('keydown', onKeyDown);

    chatE2eeTrustDialogState = {
        overlay,
        render,
        cleanup: () => {
            document.removeEventListener('keydown', onKeyDown);
            overlay.removeEventListener('click', onOverlayClick);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }
    };

    render();
}

function setChatE2eeOptionsVisibility(visible) {
    const advanced = document.getElementById('chatE2eeAdvancedControls');
    const toggleBtn = document.getElementById('chatE2eeOptionsToggle');
    if (!advanced || !toggleBtn) return;

    chatE2eeOptionsVisible = !!visible;
    advanced.style.display = chatE2eeOptionsVisible ? 'flex' : 'none';
    toggleBtn.textContent = chatE2eeOptionsVisible ? 'Hide' : 'Options';
}

function refreshChatE2eeStatusUi() {
    const toggle = document.getElementById('chatE2eeEnabled');
    const status = document.getElementById('chatE2eeStatus');
    const useLoginBtn = document.getElementById('chatE2eeUseLoginKey');
    const setKeyBtn = document.getElementById('chatE2eeSetKey');
    const clearKeyBtn = document.getElementById('chatE2eeClearKey');
    const manageTrustBtn = document.getElementById('chatE2eeManageTrust');
    const rotateKeyBtn = document.getElementById('chatE2eeRotateKey');
    const optionsToggle = document.getElementById('chatE2eeOptionsToggle');
    const advanced = document.getElementById('chatE2eeAdvancedControls');

    if (!toggle || !status || !useLoginBtn || !setKeyBtn || !clearKeyBtn || !manageTrustBtn || !rotateKeyBtn || !optionsToggle || !advanced) return;

    if (!window.ChatE2EE || !window.ChatE2EE.hasCryptoSupport || !window.ChatE2EE.hasCryptoSupport()) {
        toggle.checked = false;
        toggle.disabled = true;
        useLoginBtn.disabled = true;
        setKeyBtn.disabled = true;
        clearKeyBtn.disabled = true;
        manageTrustBtn.disabled = true;
        rotateKeyBtn.disabled = true;
        optionsToggle.disabled = true;
        status.textContent = 'E2EE unavailable';
        return;
    }

    const enabled = !!window.ChatE2EE.isEnabled();
    const hasKey = !!window.ChatE2EE.hasPassphrase();
    const mode = (window.ChatE2EE.getKeyMode && window.ChatE2EE.getKeyMode()) || 'manual';
    const usingLoginKey = mode === 'login';
    const peers = (typeof window.ChatE2EE.getKnownPeers === 'function')
        ? window.ChatE2EE.getKnownPeers()
        : [];
    const warnings = (typeof window.ChatE2EE.getTrustWarnings === 'function')
        ? window.ChatE2EE.getTrustWarnings().filter(w => w && !w.acked)
        : [];
    const verificationPendingCount = peers.filter(peer => peer && !peer.isVerified).length;
    const warningSummary = warnings.length
        ? `review key for ${warnings[0].alias}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}`
        : '';
    const verifySummary = verificationPendingCount
        ? `verify ${verificationPendingCount} peer${verificationPendingCount === 1 ? '' : 's'}`
        : '';

    toggle.checked = enabled;
    useLoginBtn.disabled = false;
    setKeyBtn.disabled = false;
    clearKeyBtn.disabled = false;
    manageTrustBtn.disabled = !(typeof window.ChatE2EE.getKnownPeers === 'function');
    rotateKeyBtn.disabled = !(usingLoginKey && hasKey && typeof window.ChatE2EE.rotateLoginKey === 'function');
    optionsToggle.disabled = false;
    const needsAttention = warnings.length || verificationPendingCount;
    status.style.color = needsAttention ? '#ffd180' : '';
    status.style.fontWeight = needsAttention ? '600' : '';
    status.style.cursor = needsAttention ? 'pointer' : '';
    const titleLines = [];
    if (warnings.length) {
        warnings.forEach(w => {
            titleLines.push(`${w.alias}: ${w.previousFingerprint || 'unknown'} -> ${w.currentFingerprint || 'unknown'}`);
        });
    }
    if (verificationPendingCount) {
        titleLines.push(`Verification pending for ${verificationPendingCount} peer(s).`);
    }
    status.title = titleLines.join('\n');

    if (usingLoginKey) {
        if (!enabled) {
            status.textContent = hasKey ? 'E2EE off (login key loaded)' : 'E2EE off (login key missing)';
        } else {
            status.textContent = hasKey ? 'E2EE on (login key)' : 'E2EE on (login key missing)';
        }
        if (warningSummary) {
            status.textContent += ` | ${warningSummary}`;
        }
        if (verifySummary) {
            status.textContent += ` | ${verifySummary}`;
        }
        return;
    }

    if (!enabled) {
        status.textContent = hasKey ? 'E2EE off (manual key loaded)' : 'E2EE off';
    } else {
        status.textContent = hasKey ? 'E2EE on (manual key)' : 'E2EE on (key missing)';
    }
    if (warningSummary) {
        status.textContent += ` | ${warningSummary}`;
    }
    if (verifySummary) {
        status.textContent += ` | ${verifySummary}`;
    }
}

async function setChatE2eeKeyFromPrompt() {
    if (!window.ChatE2EE) return;
    const passphrase = prompt('Enter chat E2EE key/passphrase (same key on every client):', '');
    if (passphrase === null) return;
    const trimmed = passphrase.trim();
    if (!trimmed) {
        alert('E2EE key cannot be empty.');
        return;
    }
    const confirmValue = prompt('Re-enter the E2EE key to confirm:', '');
    if (confirmValue === null) return;
    if (confirmValue !== trimmed) {
        alert('E2EE key mismatch.');
        return;
    }

    try {
        await window.ChatE2EE.setPassphrase(trimmed);
        refreshChatE2eeStatusUi();
        if (typeof refreshChatDisplay === 'function') {
            refreshChatDisplay();
        } else if (typeof window.refreshChatDisplay === 'function') {
            window.refreshChatDisplay();
        }
    } catch (error) {
        alert('Failed to set E2EE key: ' + ((error && error.message) ? error.message : String(error)));
    }
}

async function setChatE2eeKeyFromLogin() {
    if (!window.ChatE2EE || typeof window.ChatE2EE.useLoginKey !== 'function') return;
    try {
        await window.ChatE2EE.useLoginKey();
        refreshChatE2eeStatusUi();
        if (typeof refreshChatDisplay === 'function') {
            refreshChatDisplay();
        } else if (typeof window.refreshChatDisplay === 'function') {
            window.refreshChatDisplay();
        }
    } catch (error) {
        alert((error && error.message) ? error.message : 'Failed to load login key for E2EE.');
    }
}

async function rotateChatE2eeLoginKey() {
    if (!window.ChatE2EE || typeof window.ChatE2EE.rotateLoginKey !== 'function') return;
    const proceed = confirm('Rotate login chat key now?\n\nOld keys are kept for decrypting recent messages.');
    if (!proceed) return;
    try {
        await window.ChatE2EE.rotateLoginKey({ announce: true });
        refreshChatE2eeStatusUi();
        if (chatE2eeTrustDialogState && typeof chatE2eeTrustDialogState.render === 'function') {
            chatE2eeTrustDialogState.render();
        }
        if (typeof window.showCustomAlert === 'function') {
            window.showCustomAlert('Chat key rotated and published to peers.', {
                title: 'Chat Keys',
                type: 'success',
                icon: '#'
            });
        }
    } catch (error) {
        const msg = (error && error.message) ? error.message : 'Failed to rotate login chat key.';
        if (typeof window.showCustomAlert === 'function') {
            window.showCustomAlert(msg, {
                title: 'Chat Keys',
                type: 'warning',
                icon: '!'
            });
        } else {
            alert(msg);
        }
    }
}

function setupChatE2eeControls() {
    const toggle = document.getElementById('chatE2eeEnabled');
    const status = document.getElementById('chatE2eeStatus');
    const useLoginBtn = document.getElementById('chatE2eeUseLoginKey');
    const setKeyBtn = document.getElementById('chatE2eeSetKey');
    const clearKeyBtn = document.getElementById('chatE2eeClearKey');
    const manageTrustBtn = document.getElementById('chatE2eeManageTrust');
    const rotateKeyBtn = document.getElementById('chatE2eeRotateKey');
    const optionsToggle = document.getElementById('chatE2eeOptionsToggle');
    const advanced = document.getElementById('chatE2eeAdvancedControls');

    if (!toggle || !status || !useLoginBtn || !setKeyBtn || !clearKeyBtn || !manageTrustBtn || !rotateKeyBtn || !optionsToggle || !advanced) return;

    toggle.addEventListener('change', () => {
        if (!window.ChatE2EE) return;
        window.ChatE2EE.setEnabled(!!toggle.checked);
        refreshChatE2eeStatusUi();
    });

    setKeyBtn.addEventListener('click', () => {
        setChatE2eeKeyFromPrompt();
    });

    useLoginBtn.addEventListener('click', () => {
        setChatE2eeKeyFromLogin();
    });

    clearKeyBtn.addEventListener('click', () => {
        if (!window.ChatE2EE) return;
        window.ChatE2EE.clearPassphrase();
        refreshChatE2eeStatusUi();
        if (typeof refreshChatDisplay === 'function') {
            refreshChatDisplay();
        } else if (typeof window.refreshChatDisplay === 'function') {
            window.refreshChatDisplay();
        }
    });

    manageTrustBtn.addEventListener('click', () => {
        showChatE2eeTrustManager();
    });

    rotateKeyBtn.addEventListener('click', () => {
        rotateChatE2eeLoginKey();
    });

    optionsToggle.addEventListener('click', () => {
        setChatE2eeOptionsVisibility(!chatE2eeOptionsVisible);
    });

    status.addEventListener('click', () => {
        if (!window.ChatE2EE || typeof window.ChatE2EE.getTrustWarnings !== 'function') return;
        const warnings = window.ChatE2EE.getTrustWarnings().filter(w => w && !w.acked);
        const peers = (typeof window.ChatE2EE.getKnownPeers === 'function')
            ? window.ChatE2EE.getKnownPeers()
            : [];
        const verificationPendingCount = peers.filter(peer => peer && !peer.isVerified).length;
        if (!warnings.length && !verificationPendingCount) return;
        showChatE2eeTrustWarnings();
    });

    window.addEventListener('chat-e2ee-state-changed', () => {
        refreshChatE2eeStatusUi();
        if (chatE2eeTrustDialogState && typeof chatE2eeTrustDialogState.render === 'function') {
            chatE2eeTrustDialogState.render();
        }
    });
    setChatE2eeOptionsVisibility(false);
    refreshChatE2eeStatusUi();
}

function getChatEmoticonList() {
    return [
        '\u{1F600}', '\u{1F603}', '\u{1F604}', '\u{1F601}', '\u{1F605}', '\u{1F602}', '\u{1F923}', '\u{1F60A}',
        '\u{1F607}', '\u{1F642}', '\u{1F609}', '\u{1F60C}', '\u{1F60D}', '\u{1F970}', '\u{1F618}', '\u{1F60E}',
        '\u{1F914}', '\u{1F928}', '\u{1F610}', '\u{1F611}', '\u{1F636}', '\u{1F644}', '\u{1F62E}', '\u{1F62F}',
        '\u{1F632}', '\u{1F633}', '\u{1F61F}', '\u{1F626}', '\u{1F627}', '\u{1F628}', '\u{1F630}', '\u{1F625}',
        '\u{1F622}', '\u{1F62D}', '\u{1F624}', '\u{1F620}', '\u{1F621}', '\u{1F92C}', '\u{1F608}', '\u{1F47F}',
        '\u{1F480}', '\u{1F47B}', '\u{1F916}', '\u{1F44D}', '\u{1F44E}', '\u{1F44F}', '\u{1F64F}', '\u{1F4AA}',
        '\u{1F525}', '\u{1F4A9}', '\u{1F389}', '\u{1F3B2}', '\u{1F31F}', '\u{1F680}', '\u{1F4AC}', '\u{1F4A1}'
    ];
}

function rebuildChatEmoticonButtons() {
    const grid = document.querySelector('#emoticonPicker .emoticon-grid');
    if (!grid) return;

    const emoticons = getChatEmoticonList();
    grid.innerHTML = '';

    emoticons.forEach((emoji) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'emoticon-btn';
        btn.setAttribute('data-emoticon', emoji);
        btn.textContent = emoji;
        grid.appendChild(btn);
    });

    const toggleBtn = document.getElementById('toggleEmoticons');
    if (toggleBtn) {
        toggleBtn.textContent = emoticons[0];
    }
}

const CHAT_ATTACHMENT_PREFIX = 'CHAT_ATTACHMENT_V1:';
const CHAT_ATTACHMENT_ROOT_DIR = 'public_html/coc/chat-attachments';
const CHAT_ATTACHMENT_ACCESS_FILENAME = '.access';
let chatPendingAttachments = [];

function chatUtf8ToBase64(value) {
    try {
        const text = (value || '').toString();
        const bytes = new TextEncoder().encode(text);
        const chunkSize = 8192;
        let binary = '';
        for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
        }
        return btoa(binary);
    } catch (e) {
        return '';
    }
}

function chatBase64ToUtf8(value) {
    try {
        const compact = (value || '').toString().replace(/\s+/g, '');
        const binary = atob(compact);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
        return '';
    }
}

function chatBytesToBase64(bytes) {
    try {
        const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
        const chunkSize = 8192;
        let binary = '';
        for (let i = 0; i < arr.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, arr.subarray(i, Math.min(i + chunkSize, arr.length)));
        }
        return btoa(binary);
    } catch (e) {
        return '';
    }
}

function chatBase64ToBytes(value) {
    const compact = (value || '').toString().replace(/\s+/g, '');
    if (!compact) return new Uint8Array(0);
    try {
        const binary = atob(compact);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch (e) {
        return new Uint8Array(0);
    }
}

function chatFormatBytes(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function chatNormalizeRelativePath(path) {
    return (path || '')
        .toString()
        .replace(/\\/g, '/')
        .replace(/\/{2,}/g, '/')
        .replace(/^\/+|\/+$/g, '')
        .trim();
}

function chatSanitizePathSegment(value, maxLen = 120) {
    const safe = (value || '')
        .toString()
        .trim()
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!safe) return 'file';
    return safe.substring(0, maxLen);
}

function chatNormalizeMimeType(mimeType) {
    return (mimeType || '').toString().toLowerCase().split(';')[0].trim();
}

function chatGuessMimeFromFilename(filename) {
    const ext = ((filename || '').split('.').pop() || '').toLowerCase();
    const mimeMap = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
        mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
        mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
        pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', csv: 'text/csv', html: 'text/html'
    };
    return mimeMap[ext] || 'application/octet-stream';
}

function chatSanitizeAccessUsername(value) {
    let raw = (value || '').toString().trim();
    if (!raw) return '';
    raw = raw.replace(/^OK:\s*/i, '').replace(/^OK\s+/i, '');
    const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '');
    const upper = safe.toUpperCase();
    if (!safe || upper === 'OK' || upper === 'SL' || upper === 'GM' || upper === 'PLAYER') return '';
    return safe;
}

function chatGetLoginUsername() {
    let login = '';
    try {
        login = (appStorage.getItem('coc_login_username') || '').toString().trim();
    } catch (e) {
        login = '';
    }
    if (!login && window.loginManager && typeof window.loginManager.getUsername === 'function') {
        try {
            login = (window.loginManager.getUsername() || '').toString().trim();
        } catch (e) {
            login = '';
        }
    }
    return chatSanitizeAccessUsername(login);
}

function chatToPublicWebPath(path) {
    const normalized = chatNormalizeRelativePath(path);
    if (!normalized) return '';
    return normalized.startsWith('public_html/') ? normalized.substring(12) : normalized;
}

function chatBuildPublicFileUrl(loginUsername, relativePath) {
    const safeLogin = chatSanitizeAccessUsername(loginUsername);
    const publicPath = chatToPublicWebPath(relativePath);
    if (!safeLogin || !publicPath) return '';
    const encodedPath = publicPath.split('/').filter(Boolean).map((segment) => encodeURIComponent(segment)).join('/');
    if (!encodedPath) return '';
    return `${window.location.origin}/~${encodeURIComponent(safeLogin)}/${encodedPath}?v=${Date.now()}`;
}

async function chatEnsureDirectoryRecursive(dirPath) {
    const normalized = chatNormalizeRelativePath(dirPath);
    if (!normalized) return;
    if (!window.serverFiles || typeof window.serverFiles.mkdir !== 'function') {
        throw new Error('serverFiles unavailable');
    }
    const parts = normalized.split('/').filter(Boolean);
    let path = '';
    for (let i = 0; i < parts.length; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        try {
            await window.serverFiles.mkdir(path);
        } catch (e) {
            const msg = ((e && e.message) ? e.message : String(e || '')).toUpperCase();
            if (!msg.includes('ALREADY_EXISTS')) throw e;
        }
    }
}

async function chatWriteAccessFile(dirPath, allowedLogins, options) {
    if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
        throw new Error('serverFiles unavailable');
    }
    const opts = (options && typeof options === 'object') ? options : {};
    const allowAll = !!opts.allowAll;
    const dedup = Array.from(new Set((allowedLogins || [])
        .map((v) => chatSanitizeAccessUsername(v))
        .filter(Boolean)));
    let accessText = '';
    if (allowAll) {
        accessText = '# Auto-managed chat attachment access\nallow: all\n';
    } else {
        if (!dedup.length) throw new Error('No recipient logins resolved for attachment access.');
        const allowLines = dedup.map((user) => `allow: ${user}`).join('\n');
        accessText = `# Auto-managed chat attachment access\n${allowLines}\n`;
    }
    const accessBase64 = chatUtf8ToBase64(accessText);
    if (!accessBase64) throw new Error('Could not encode .access file.');
    await window.serverFiles.uploadFile(CHAT_ATTACHMENT_ACCESS_FILENAME, accessBase64, dirPath);
}

async function chatResolveRecipientLogins(recipient) {
    const target = (recipient || 'ALL').toString().trim();
    const senderLogin = chatGetLoginUsername();
    const resolved = new Set();
    if (senderLogin) resolved.add(senderLogin);

    if (target.toUpperCase() === 'ALL') {
        if (window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
            Object.values(window.chatUsernameMap).forEach((login) => {
                const safe = chatSanitizeAccessUsername(login);
                if (safe) resolved.add(safe);
            });
        }
        const onlySenderKnown = resolved.size <= (senderLogin ? 1 : 0);
        return {
            senderLogin,
            recipientLogins: Array.from(resolved),
            allowAllAccess: onlySenderKnown
        };
    }

    let recipientLogin = '';
    if (typeof window.resolveSessionLoginUsername === 'function') {
        try {
            const requester = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'SL') || 'SL';
            recipientLogin = await window.resolveSessionLoginUsername(target, requester);
        } catch (e) {
            recipientLogin = '';
        }
    }
    if (!recipientLogin && window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
        recipientLogin = window.chatUsernameMap[target] || '';
    }
    if (!recipientLogin) {
        try {
            recipientLogin = appStorage.getItem('coc_session_to_login_' + target) || '';
        } catch (e) {
            recipientLogin = '';
        }
    }
    recipientLogin = chatSanitizeAccessUsername(recipientLogin);
    if (!recipientLogin) {
        throw new Error(`Could not resolve recipient login for ${target}.`);
    }
    resolved.add(recipientLogin);
    return {
        senderLogin,
        recipientLogins: Array.from(resolved),
        allowAllAccess: false
    };
}

async function chatEncryptAttachmentBuffer(buffer) {
    if (!window.crypto || !window.crypto.subtle) {
        throw new Error('WebCrypto unavailable for attachment encryption.');
    }
    const plain = buffer instanceof ArrayBuffer ? buffer : buffer.buffer;
    const keyBytes = window.crypto.getRandomValues(new Uint8Array(32));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const key = await window.crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
    const encrypted = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, plain);
    return {
        encryptedBytes: new Uint8Array(encrypted),
        keyB64: chatBytesToBase64(keyBytes),
        ivB64: chatBytesToBase64(iv)
    };
}

function getChatAttachmentState() {
    if (!window.__chatAttachmentState) {
        window.__chatAttachmentState = {
            blobByKey: new Map(),
            blobUrlByKey: new Map(),
            pendingByKey: new Map()
        };
    }
    return window.__chatAttachmentState;
}

function getChatAttachmentKey(payload) {
    const id = (payload && payload.id) ? payload.id : '';
    const url = (payload && payload.url) ? payload.url : '';
    return `${id}|${url}`;
}

function parseChatAttachmentPayload(messageText) {
    if (typeof messageText !== 'string' || !messageText.startsWith(CHAT_ATTACHMENT_PREFIX)) return null;
    const encoded = messageText.substring(CHAT_ATTACHMENT_PREFIX.length).trim();
    if (!encoded) return null;
    try {
        const decoded = chatBase64ToUtf8(encoded);
        if (!decoded) return null;
        const payload = JSON.parse(decoded);
        if (!payload || typeof payload !== 'object') return null;
        if (!payload.url || !payload.key || !payload.iv) return null;
        return payload;
    } catch (e) {
        return null;
    }
}

async function decryptChatAttachmentToBlob(payload) {
    if (!payload || !payload.url || !payload.key || !payload.iv) {
        throw new Error('Invalid attachment payload.');
    }
    const response = await fetch(payload.url, { mode: 'cors', credentials: 'include' });
    if (!response.ok) throw new Error(`Attachment download failed (${response.status}).`);
    const encryptedBuffer = await response.arrayBuffer();
    const keyBytes = chatBase64ToBytes(payload.key);
    const ivBytes = chatBase64ToBytes(payload.iv);
    if (!keyBytes.length || !ivBytes.length) throw new Error('Attachment key data is invalid.');
    const cryptoKey = await window.crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
    const decrypted = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, cryptoKey, encryptedBuffer);
    const mimeType = chatNormalizeMimeType(payload.mimeType) || chatGuessMimeFromFilename(payload.filename || payload.name || 'file.bin');
    return new Blob([decrypted], { type: mimeType || 'application/octet-stream' });
}

function getChatAttachmentBlobUrl(payload) {
    const state = getChatAttachmentState();
    const cacheKey = getChatAttachmentKey(payload);
    if (state.blobUrlByKey.has(cacheKey)) {
        return Promise.resolve(state.blobUrlByKey.get(cacheKey));
    }
    if (state.pendingByKey.has(cacheKey)) {
        return state.pendingByKey.get(cacheKey);
    }
    const pending = decryptChatAttachmentToBlob(payload).then((blob) => {
        state.blobByKey.set(cacheKey, blob);
        const url = URL.createObjectURL(blob);
        state.blobUrlByKey.set(cacheKey, url);
        state.pendingByKey.delete(cacheKey);
        return url;
    }).catch((error) => {
        state.pendingByKey.delete(cacheKey);
        throw error;
    });
    state.pendingByKey.set(cacheKey, pending);
    return pending;
}

async function getChatAttachmentBlob(payload) {
    const state = getChatAttachmentState();
    const cacheKey = getChatAttachmentKey(payload);
    if (state.blobByKey.has(cacheKey)) {
        return state.blobByKey.get(cacheKey);
    }
    const blob = await decryptChatAttachmentToBlob(payload);
    state.blobByKey.set(cacheKey, blob);
    if (!state.blobUrlByKey.has(cacheKey)) {
        state.blobUrlByKey.set(cacheKey, URL.createObjectURL(blob));
    }
    return blob;
}

function chatCreateAttachmentFileLike(fileName, content, mimeType) {
    const filename = (fileName || 'attachment.bin').toString().trim() || 'attachment.bin';
    const normalizedMime = chatNormalizeMimeType(mimeType) || chatGuessMimeFromFilename(filename);
    let blob = null;

    if (typeof Blob !== 'undefined' && content instanceof Blob) {
        blob = content.type ? content : new Blob([content], { type: normalizedMime || 'application/octet-stream' });
    } else if (content instanceof Uint8Array || content instanceof ArrayBuffer || typeof content === 'string') {
        blob = new Blob([content], { type: normalizedMime || 'application/octet-stream' });
    } else {
        blob = new Blob([String(content || '')], { type: normalizedMime || 'application/octet-stream' });
    }

    if (typeof File !== 'undefined') {
        try {
            return new File([blob], filename, { type: normalizedMime || blob.type || 'application/octet-stream' });
        } catch (e) {
            // Fall back to a lightweight file-like wrapper.
        }
    }

    return {
        name: filename,
        size: blob.size || 0,
        type: normalizedMime || blob.type || 'application/octet-stream',
        arrayBuffer: () => blob.arrayBuffer()
    };
}

function queueChatAttachmentFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function') return false;
    chatPendingAttachments.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        file: file
    });
    return true;
}

async function chatAddAttachmentsFromLocalPicker() {
    if (typeof window.showFileUploadPicker !== 'function') return false;
    const pickerResult = await window.showFileUploadPicker({
        accept: '*/*',
        multiple: true,
        binary: true
    });
    if (!pickerResult) return true;
    const pickedFiles = Array.isArray(pickerResult.files) ? pickerResult.files : [pickerResult];
    let added = 0;
    for (let i = 0; i < pickedFiles.length; i++) {
        const fileEntry = pickedFiles[i];
        if (!fileEntry || fileEntry.error || !fileEntry.content) continue;
        const bytes = chatBase64ToBytes(fileEntry.content);
        const fileLike = chatCreateAttachmentFileLike(
            fileEntry.filename || 'attachment.bin',
            bytes,
            fileEntry.mimeType
        );
        if (queueChatAttachmentFile(fileLike)) added++;
    }
    if (added > 0) renderChatAttachmentQueue();
    return true;
}

async function chatAddAttachmentFromVfs() {
    if (typeof window.showVfsOpenDialog !== 'function') {
        throw new Error('Local FS open dialog not available.');
    }
    const vfsResult = await window.showVfsOpenDialog({ recentApp: 'chat' });
    if (!vfsResult || !vfsResult.loaded) return;
    const fileLike = chatCreateAttachmentFileLike(
        vfsResult.filename || 'attachment.bin',
        vfsResult.content,
        vfsResult.mimeType
    );
    if (queueChatAttachmentFile(fileLike)) renderChatAttachmentQueue();
}

async function chatAddAttachmentFromServer() {
    if (typeof window.showServerOpenDialog !== 'function') {
        throw new Error('Server open dialog not available.');
    }
    const serverResult = await window.showServerOpenDialog({ recentApp: 'chat', binary: true });
    if (!serverResult || !serverResult.loaded) return;
    const bytes = chatBase64ToBytes(serverResult.content || '');
    const fileLike = chatCreateAttachmentFileLike(
        serverResult.filename || 'attachment.bin',
        bytes,
        serverResult.mimeType
    );
    if (queueChatAttachmentFile(fileLike)) renderChatAttachmentQueue();
}

async function chatSaveAttachmentWithDialog(payload) {
    const blob = await getChatAttachmentBlob(payload);
    const fileName = (payload.filename || payload.name || 'attachment.bin').toString();
    const mimeType = chatNormalizeMimeType(payload.mimeType) || blob.type || chatGuessMimeFromFilename(fileName);
    const hasVfs = !!(window.virtualFS && typeof window.showVfsSaveDialog === 'function');

    if (typeof window.showAppFileSaveSelector === 'function') {
        const destination = await window.showAppFileSaveSelector({
            hasVfs: hasVfs,
            canCompress: false
        });
        if (!destination || !destination.dest) return { saved: false };

        if (destination.dest === 'vfs') {
            if (typeof window.showVfsSaveDialog !== 'function') {
                throw new Error('Local FS save dialog not available.');
            }
            const buffer = await blob.arrayBuffer();
            return window.showVfsSaveDialog(fileName, buffer, {
                recentApp: 'chat',
                mimeType: mimeType
            });
        }

        if (destination.dest === 'server') {
            if (typeof window.showServerSaveDialog !== 'function') {
                throw new Error('Server save dialog not available.');
            }
            return window.showServerSaveDialog(fileName, blob, {
                rawBinary: true,
                noCompress: true,
                recentApp: 'chat'
            });
        }
    }

    if (typeof window.saveFileLocally === 'function') {
        return window.saveFileLocally(fileName, blob);
    }

    const fallbackUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = fallbackUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(fallbackUrl);
    return { saved: true, name: fileName };
}

function renderChatAttachmentPayload(container, payload) {
    container.textContent = '';
    const card = document.createElement('div');
    card.className = 'chat-attachment-card';

    const head = document.createElement('div');
    head.className = 'chat-attachment-head';
    const title = document.createElement('div');
    title.className = 'chat-attachment-title';
    title.textContent = payload.filename || payload.name || 'Encrypted Attachment';
    const meta = document.createElement('div');
    meta.className = 'chat-attachment-meta';
    meta.textContent = `${(chatNormalizeMimeType(payload.mimeType) || 'file')} | ${chatFormatBytes(payload.size || 0)} | E2EE`;
    head.appendChild(title);
    head.appendChild(meta);

    const preview = document.createElement('div');
    preview.className = 'chat-attachment-preview';
    const status = document.createElement('div');
    status.className = 'chat-attachment-status';
    status.textContent = 'Decrypting attachment preview...';
    preview.appendChild(status);

    const actions = document.createElement('div');
    actions.className = 'chat-attachment-actions';
    const downloadBtn = document.createElement('a');
    downloadBtn.className = 'chat-attachment-btn';
    downloadBtn.textContent = 'Save...';
    downloadBtn.href = '#';
    downloadBtn.addEventListener('click', async (event) => {
        event.preventDefault();
        try {
            await chatSaveAttachmentWithDialog(payload);
        } catch (error) {
            alert((error && error.message) ? error.message : 'Failed to decrypt attachment.');
        }
    });
    actions.appendChild(downloadBtn);

    card.appendChild(head);
    card.appendChild(preview);
    card.appendChild(actions);
    container.appendChild(card);

    const mimeType = chatNormalizeMimeType(payload.mimeType) || chatGuessMimeFromFilename(payload.filename || payload.name || '');
    getChatAttachmentBlobUrl(payload).then((blobUrl) => {
        preview.textContent = '';
        if (mimeType.startsWith('image/')) {
            const img = document.createElement('img');
            img.src = blobUrl;
            img.alt = payload.filename || 'attachment image';
            preview.appendChild(img);
            return;
        }
        if (mimeType.startsWith('video/')) {
            const video = document.createElement('video');
            video.controls = true;
            video.preload = 'metadata';
            video.src = blobUrl;
            preview.appendChild(video);
            return;
        }
        if (mimeType.startsWith('audio/')) {
            const audio = document.createElement('audio');
            audio.controls = true;
            audio.preload = 'metadata';
            audio.src = blobUrl;
            preview.appendChild(audio);
            return;
        }
        const info = document.createElement('div');
        info.className = 'chat-attachment-status';
        info.textContent = 'Encrypted file ready for download.';
        preview.appendChild(info);
    }).catch((error) => {
        status.classList.add('chat-attachment-error');
        status.textContent = (error && error.message) ? error.message : 'Failed to decrypt attachment.';
    });
}

function renderChatAttachmentQueue() {
    const queueEl = document.getElementById('chatAttachmentQueue');
    if (!queueEl) return;
    if (!chatPendingAttachments.length) {
        queueEl.style.display = 'none';
        queueEl.innerHTML = '';
        return;
    }

    queueEl.style.display = 'block';
    queueEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'chat-attachment-queue-header';
    header.textContent = `Attachments (${chatPendingAttachments.length})`;
    queueEl.appendChild(header);

    chatPendingAttachments.forEach((entry) => {
        const row = document.createElement('div');
        row.className = 'chat-attachment-queue-item';

        const name = document.createElement('div');
        name.className = 'chat-attachment-queue-name';
        name.textContent = entry.file.name || 'attachment';

        const size = document.createElement('div');
        size.className = 'chat-attachment-queue-size';
        size.textContent = chatFormatBytes(entry.file.size || 0);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'chat-attachment-remove';
        remove.textContent = 'X';
        remove.addEventListener('click', () => {
            chatPendingAttachments = chatPendingAttachments.filter((item) => item.id !== entry.id);
            renderChatAttachmentQueue();
        });

        row.appendChild(name);
        row.appendChild(size);
        row.appendChild(remove);
        queueEl.appendChild(row);
    });
}

function setupChatAttachmentControls() {
    const attachBtn = document.getElementById('chatAttach');
    const fileInput = document.getElementById('chatAttachmentInput');
    if (!attachBtn || !fileInput) return;

    attachBtn.addEventListener('click', async () => {
        try {
            if (typeof window.showAppFileOpenSelector !== 'function') {
                fileInput.click();
                return;
            }

            const hasVfs = !!(window.virtualFS && typeof window.showVfsOpenDialog === 'function');
            const sourceChoice = await window.showAppFileOpenSelector({ hasVfs: hasVfs });
            if (!sourceChoice || !sourceChoice.source) return;

            if (sourceChoice.source === 'file') {
                const usedStandardPicker = await chatAddAttachmentsFromLocalPicker();
                if (!usedStandardPicker) {
                    fileInput.click();
                }
                return;
            }

            if (sourceChoice.source === 'vfs') {
                await chatAddAttachmentFromVfs();
                return;
            }

            if (sourceChoice.source === 'server') {
                await chatAddAttachmentFromServer();
                return;
            }
        } catch (error) {
            alert((error && error.message) ? error.message : 'Failed to add attachment.');
        }
    });

    fileInput.addEventListener('change', () => {
        const files = Array.from(fileInput.files || []);
        files.forEach((file) => {
            if (!file) return;
            queueChatAttachmentFile(file);
        });
        fileInput.value = '';
        renderChatAttachmentQueue();
    });
}

async function buildEncryptedChatAttachmentMessage(file, recipient) {
    if (!file) throw new Error('Missing attachment file.');
    if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
        throw new Error('Server file upload is not available.');
    }
    if (!window.crypto || !window.crypto.subtle) {
        throw new Error('WebCrypto unavailable.');
    }
    const senderLogin = chatGetLoginUsername();
    if (!senderLogin) {
        throw new Error('Login required to upload encrypted attachments.');
    }

    const loginData = await chatResolveRecipientLogins(recipient);
    const allowedLogins = Array.from(new Set([senderLogin].concat(loginData.recipientLogins || [])));

    const originalName = (file.name || 'attachment.bin').toString();
    const safeName = chatSanitizePathSegment(originalName, 100);
    const attachId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const dirPath = `${CHAT_ATTACHMENT_ROOT_DIR}/${attachId}`;
    const encryptedFilename = `${safeName}.enc`;
    const relativePath = `${chatNormalizeRelativePath(dirPath)}/${encryptedFilename}`;

    await chatEnsureDirectoryRecursive(dirPath);
    await chatWriteAccessFile(dirPath, allowedLogins, {
        allowAll: !!loginData.allowAllAccess
    });

    const fileBuffer = await file.arrayBuffer();
    const encrypted = await chatEncryptAttachmentBuffer(fileBuffer);
    await window.serverFiles.uploadFile(encryptedFilename, encrypted.encryptedBytes.buffer, dirPath);

    const mimeType = chatNormalizeMimeType(file.type) || chatGuessMimeFromFilename(originalName);
    const payload = {
        v: 1,
        type: 'chat_attachment',
        id: attachId,
        name: originalName,
        filename: originalName,
        mimeType: mimeType,
        size: file.size || 0,
        enc: 'AES-GCM',
        iv: encrypted.ivB64,
        key: encrypted.keyB64,
        loginUsername: senderLogin,
        filePath: relativePath,
        url: chatBuildPublicFileUrl(senderLogin, relativePath),
        ts: Date.now()
    };

    const encodedPayload = chatUtf8ToBase64(JSON.stringify(payload));
    if (!encodedPayload) throw new Error('Failed to encode attachment payload.');
    return CHAT_ATTACHMENT_PREFIX + encodedPayload;
}

const CHAT_MESSAGE_LINK_REGEX = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;

function getChatLinkPreviewState() {
    if (!window.__chatLinkPreviewState) {
        window.__chatLinkPreviewState = {
            cache: new Map(),
            pending: new Map()
        };
    }
    return window.__chatLinkPreviewState;
}

function normalizeChatPreviewUrl(candidate) {
    if (typeof candidate !== 'string') return '';
    let value = candidate.trim();
    if (!value) return '';
    if (/^www\./i.test(value)) {
        value = 'https://' + value;
    }
    if (!/^https?:\/\//i.test(value)) return '';
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        return parsed.href;
    } catch (e) {
        return '';
    }
}

function getChatPreviewDomain(url) {
    try {
        const parsed = new URL(url);
        return (parsed.hostname || '').replace(/^www\./i, '') || parsed.hostname || url;
    } catch (e) {
        return url;
    }
}

function getChatPreviewScreenshotCandidates(url) {
    const normalized = normalizeChatPreviewUrl(url);
    if (!normalized) return [];
    const encoded = encodeURIComponent(normalized);
    return [
        'https://s.wordpress.com/mshots/v1/' + encoded + '?w=800',
        'https://image.thum.io/get/width/900/crop/560/noanimate/' + normalized
    ];
}

function buildChatPreviewFallback(url) {
    const screenshots = getChatPreviewScreenshotCandidates(url);
    return {
        url: url,
        domain: getChatPreviewDomain(url),
        title: getChatPreviewDomain(url),
        description: '',
        image: screenshots[0] || '',
        screenshots: screenshots
    };
}

function parseChatMessageLinks(text) {
    const links = [];
    if (typeof text !== 'string' || !text) return links;

    CHAT_MESSAGE_LINK_REGEX.lastIndex = 0;
    let match = null;
    while ((match = CHAT_MESSAGE_LINK_REGEX.exec(text)) !== null) {
        const raw = match[0] || '';
        const linkText = raw.replace(/[)\],.!?;:]+$/, '');
        const trailing = raw.slice(linkText.length);
        const normalized = normalizeChatPreviewUrl(linkText);
        if (!normalized || !linkText) continue;
        links.push({
            start: match.index,
            end: match.index + raw.length,
            linkText: linkText,
            trailingText: trailing,
            url: normalized
        });
    }

    return links;
}

function getChatMetaContent(doc, selectors) {
    if (!doc || !Array.isArray(selectors)) return '';
    for (let i = 0; i < selectors.length; i++) {
        const selector = selectors[i];
        const el = doc.querySelector(selector);
        if (!el) continue;
        const value = (el.getAttribute('content') || el.getAttribute('href') || el.textContent || '').trim();
        if (value) return value;
    }
    return '';
}

function absoluteChatPreviewUrl(value, baseUrl) {
    if (!value) return '';
    try {
        return new URL(value, baseUrl).href;
    } catch (e) {
        return '';
    }
}

async function fetchChatLinkPreviewMeta(url) {
    const fallback = buildChatPreviewFallback(url);
    let response = null;
    try {
        const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        let timeoutId = null;
        if (controller) {
            timeoutId = setTimeout(() => {
                controller.abort();
            }, 4000);
        }

        response = await fetch(url, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            signal: controller ? controller.signal : undefined
        });

        if (timeoutId) clearTimeout(timeoutId);

        if (!response || !response.ok) {
            return fallback;
        }

        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (!contentType.includes('text/html')) {
            return fallback;
        }

        let html = await response.text();
        if (html.length > 250000) {
            html = html.slice(0, 250000);
        }

        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const resolvedUrl = response.url || url;

        const title = getChatMetaContent(doc, [
            'meta[property="og:title"]',
            'meta[name="twitter:title"]',
            'title'
        ]);
        const description = getChatMetaContent(doc, [
            'meta[property="og:description"]',
            'meta[name="description"]',
            'meta[name="twitter:description"]'
        ]);
        const image = absoluteChatPreviewUrl(getChatMetaContent(doc, [
            'meta[property="og:image"]',
            'meta[name="twitter:image"]'
        ]), resolvedUrl);
        const canonicalUrl = absoluteChatPreviewUrl(getChatMetaContent(doc, [
            'meta[property="og:url"]',
            'link[rel="canonical"]'
        ]), resolvedUrl) || resolvedUrl;

        return {
            url: canonicalUrl,
            domain: getChatPreviewDomain(canonicalUrl),
            title: (title || fallback.title).slice(0, 180),
            description: (description || '').slice(0, 280),
            image: image || fallback.image || '',
            screenshots: getChatPreviewScreenshotCandidates(canonicalUrl)
        };
    } catch (e) {
        return fallback;
    }
}

function getChatLinkPreviewMeta(url) {
    const state = getChatLinkPreviewState();
    if (state.cache.has(url)) {
        return Promise.resolve(state.cache.get(url));
    }
    if (state.pending.has(url)) {
        return state.pending.get(url);
    }

    const pending = fetchChatLinkPreviewMeta(url)
        .then((meta) => {
            state.cache.set(url, meta);
            state.pending.delete(url);
            return meta;
        })
        .catch(() => {
            const fallback = buildChatPreviewFallback(url);
            state.cache.set(url, fallback);
            state.pending.delete(url);
            return fallback;
        });

    state.pending.set(url, pending);
    return pending;
}

function appendChatTextWithBreaks(parent, text) {
    if (!parent || typeof text !== 'string' || !text) return;
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
        if (parts[i]) {
            parent.appendChild(document.createTextNode(parts[i]));
        }
        if (i < parts.length - 1) {
            parent.appendChild(document.createElement('br'));
        }
    }
}

function createChatInlineLink(url, label) {
    const anchor = document.createElement('a');
    anchor.className = 'chat-inline-link';
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer nofollow';
    anchor.textContent = label || url;
    return anchor;
}

function createChatLinkPreviewCard(url) {
    const wrapper = document.createElement('a');
    wrapper.className = 'chat-link-preview is-loading';
    wrapper.href = url;
    wrapper.target = '_blank';
    wrapper.rel = 'noopener noreferrer nofollow';

    const image = document.createElement('img');
    image.className = 'chat-link-preview-image';
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.style.display = 'none';

    const body = document.createElement('div');
    body.className = 'chat-link-preview-body';

    const domainDiv = document.createElement('div');
    domainDiv.className = 'chat-link-preview-domain';
    domainDiv.textContent = getChatPreviewDomain(url);

    const titleDiv = document.createElement('div');
    titleDiv.className = 'chat-link-preview-title';
    titleDiv.textContent = 'Loading link preview...';

    const descDiv = document.createElement('div');
    descDiv.className = 'chat-link-preview-description';
    descDiv.textContent = '';

    body.appendChild(domainDiv);
    body.appendChild(titleDiv);
    body.appendChild(descDiv);
    wrapper.appendChild(image);
    wrapper.appendChild(body);

    function applyImageSources(meta) {
        const candidates = [];

        if (meta && Array.isArray(meta.screenshots)) {
            meta.screenshots.forEach((item) => {
                if (item && candidates.indexOf(item) === -1) {
                    candidates.push(item);
                }
            });
        }

        if (!candidates.length) {
            const fallbackCandidates = getChatPreviewScreenshotCandidates((meta && meta.url) ? meta.url : url);
            fallbackCandidates.forEach((item) => {
                if (item && candidates.indexOf(item) === -1) {
                    candidates.push(item);
                }
            });
        }

        // Use OG/Twitter image only as a final fallback, so preview looks like the page itself.
        if (meta && meta.image && candidates.indexOf(meta.image) === -1) {
            candidates.push(meta.image);
        }

        if (!candidates.length) {
            image.removeAttribute('src');
            image.style.display = 'none';
            image.onerror = null;
            return;
        }

        let index = 0;
        image.onerror = () => {
            index += 1;
            if (index >= candidates.length) {
                image.onerror = null;
                image.removeAttribute('src');
                image.style.display = 'none';
                return;
            }
            image.src = candidates[index];
        };
        image.src = candidates[index];
        image.style.display = 'block';
    }

    getChatLinkPreviewMeta(url).then((meta) => {
        const resolved = meta || buildChatPreviewFallback(url);
        wrapper.classList.remove('is-loading');
        wrapper.href = resolved.url || url;
        domainDiv.textContent = resolved.domain || getChatPreviewDomain(url);
        titleDiv.textContent = resolved.title || getChatPreviewDomain(url);
        if (resolved.description) {
            descDiv.textContent = resolved.description;
            descDiv.style.display = '';
        } else {
            descDiv.textContent = '';
            descDiv.style.display = 'none';
        }
        applyImageSources(resolved);
    });

    return wrapper;
}

function renderChatMessageWithLinkPreviews(container, messageText) {
    if (!container) return;

    const text = (typeof messageText === 'string') ? messageText : String(messageText || '');
    const attachmentPayload = parseChatAttachmentPayload(text);
    if (attachmentPayload) {
        renderChatAttachmentPayload(container, attachmentPayload);
        return;
    }
    const links = parseChatMessageLinks(text);
    if (!links.length) {
        container.textContent = text;
        return;
    }

    container.textContent = '';
    let cursor = 0;
    for (let i = 0; i < links.length; i++) {
        const link = links[i];
        appendChatTextWithBreaks(container, text.slice(cursor, link.start));
        container.appendChild(createChatInlineLink(link.url, link.linkText));
        appendChatTextWithBreaks(container, link.trailingText);
        cursor = link.end;
    }
    appendChatTextWithBreaks(container, text.slice(cursor));

    container.appendChild(createChatLinkPreviewCard(links[0].url));
}

window.renderChatMessageWithLinkPreviews = renderChatMessageWithLinkPreviews;

// Send chat message to server
function resolveChatDeliveryTarget(input) {
    const target = getChatRecipientTargetSession(input);
    if (target !== 'SL') return target;
    const manager = window.loginManager;
    const game = manager?.getActiveGameState?.();
    if (!game?.gameName) return target;
    // Encryption happens before TSim can translate the legacy Keeper alias.
    const login = normalizeSessionName(manager.getUsername?.());
    const gm = normalizeSessionName(game.gm);
    if (!game.verified || !gm || !login ||
        normalizeSessionName(game.username).toUpperCase() !== login.toUpperCase()) return '';
    return gm;
}

async function sendChatMessage() {
    const messageInput = document.getElementById('chatMessage');
    const recipientSelect = document.getElementById('chatRecipient');
    const messageText = messageInput.value.trim();
    const queuedAttachments = chatPendingAttachments.slice();
    const hasAttachments = queuedAttachments.length > 0;
    const recipientInput = normalizeSessionName(recipientSelect.value);
    const recipient = resolveChatDeliveryTarget(recipientInput);

    if (!messageText && !hasAttachments) {
        alert('Please enter a message or add attachment(s).');
        return;
    }
    if (!recipient) {
        alert(isKeeperChatIdentity(recipientInput)
            ? 'Cannot verify the current game GM. Reconnect before sending.'
            : 'Please select a recipient');
        return;
    }

    const playerName = window.getPlayerName();
    const keeperMode = window.isKeeperMode();

    if (!keeperMode && !playerName) {
        alert('Please enter your player name first');
        return;
    }

    if (keeperMode) {
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            alert('Please log in first');
            return;
        }
    }

    try {
        const useE2ee = !!(window.ChatE2EE && window.ChatE2EE.isEnabled && window.ChatE2EE.isEnabled());
        if (appStorage.getItem('coc_chat_pq_required') === '1' &&
            (!useE2ee || typeof window.ChatE2EE.encryptMessage !== 'function')) {
            throw new Error('PQ chat requires login encryption.');
        }
        const senderName = keeperMode ? 'Keeper' : playerName;
        const historyFrom = keeperMode ? 'SL' : normalizeSessionName(playerName);
        const pushLocalSentMessage = (messageValue, timestampValue) => {
            const historyEntry = {
                timestamp: timestampValue,
                from: historyFrom,
                to: recipient || 'ALL',
                message: messageValue,
                raw: ''
            };
            if (typeof window.addChatMessageToHistory === 'function') {
                window.addChatMessageToHistory(historyEntry);
            }
            displayChatMessage({
                sender: senderName,
                message: messageValue,
                recipient,
                timestamp: timestampValue,
                isSent: true
            });
        };

        if (typeof window.sendChatMessageProgrammatic === 'function') {
            const chatPanel = document.getElementById('chatPanel');
            const titleEl = chatPanel ? chatPanel.querySelector('.chat-header h2') : null;
            const originalTitle = titleEl ? titleEl.textContent : '';

            if (messageText) {
                await window.sendChatMessageProgrammatic(messageText, recipient, {
                    accountChat: true,
                    encrypt: useE2ee
                });
                window.refreshChatDisplay?.();
            }

            if (hasAttachments) {
                if (!useE2ee) {
                    throw new Error('Attachments require Chat E2EE to be enabled.');
                }
                if (titleEl) {
                    titleEl.textContent = `Uploading ${queuedAttachments.length} attachment(s)...`;
                }
                for (let i = 0; i < queuedAttachments.length; i++) {
                    const entry = queuedAttachments[i];
                    const attachmentMessage = await buildEncryptedChatAttachmentMessage(entry.file, recipient);
                    await window.sendChatMessageProgrammatic(attachmentMessage, recipient, {
                        accountChat: true,
                        encrypt: true
                    });
                    window.refreshChatDisplay?.();
                }
                chatPendingAttachments = [];
                renderChatAttachmentQueue();
            }

            if (titleEl && hasAttachments) titleEl.textContent = originalTitle || 'Chat';
            if (messageInput.value.trim() === messageText) messageInput.value = '';
        } else {
            if (hasAttachments) {
                alert('Attachments require full chat service support. Reconnect and try again.');
                return;
            }
            let outgoingMessage = messageText;
            if (useE2ee && window.ChatE2EE && typeof window.ChatE2EE.encryptMessage === 'function') {
                outgoingMessage = await window.ChatE2EE.encryptMessage(messageText, recipient);
            }
            const sent = window.TSimWebSocket && window.TSimWebSocket.chat(recipient, outgoingMessage);
            if (!sent) {
                alert('Failed to send message - WebSocket not connected');
                return;
            }
            pushLocalSentMessage(messageText, new Date());
            messageInput.value = '';
        }
    } catch (error) {
        alert('Error sending message: ' + error.message);
    }
}

// Display chat message in the UI
function displayChatMessage(messageData) {
    const rawMessage = messageData && typeof messageData.message === 'string' ? messageData.message : '';
    const renderMessage = (window.ChatE2EE && typeof window.ChatE2EE.getRenderableText === 'function')
        ? window.ChatE2EE.getRenderableText(rawMessage)
        : rawMessage;
    if (renderMessage.startsWith('__CHAT_E2EE_PEER_TEST__')) {
        return;
    }

    const log = document.getElementById('chatMessagesLog');
    const messageDiv = document.createElement('div');
    messageDiv.className = 'chat-message ' + (messageData.isSent ? 'sent' : 'received');

    const senderDiv = document.createElement('div');
    senderDiv.className = 'chat-message-sender';

    // Show sender and recipient, with avatar icons
    if (messageData.isSent) {
        const recipientRaw = messageData.recipient || 'ALL';
        const recipientText = recipientRaw;
        senderDiv.textContent = `You → ${recipientText}`;
    } else {
        // Add avatar for received messages
        const senderName = normalizeSessionName(messageData.sender);
        senderDiv.setAttribute('data-sender', senderName);
        var senderAvatar = null;
        if (isKeeperChatIdentity(senderName) && typeof window.createKeeperAvatarIcon === 'function') {
            senderAvatar = window.createKeeperAvatarIcon(20);
        } else if (typeof window.createPlayerAvatarIcon === 'function') {
            var loginUser = chatUsernameMap[senderName] || '';
            senderAvatar = window.createPlayerAvatarIcon(senderName, 20, loginUser);
        }
        if (senderAvatar) {
            senderAvatar.style.display = 'inline-block';
            senderAvatar.style.verticalAlign = 'middle';
            senderAvatar.style.marginRight = '4px';
            senderDiv.appendChild(senderAvatar);
        }
        var senderText = document.createElement('span');
        senderText.textContent = chatSenderLabel(senderName, messageData.senderLogin);
        senderDiv.appendChild(senderText);
    }

    const textDiv = document.createElement('div');
    textDiv.className = 'chat-message-text';
    if (typeof window.renderChatMessageWithLinkPreviews === 'function') {
        window.renderChatMessageWithLinkPreviews(textDiv, renderMessage);
    } else {
        textDiv.textContent = renderMessage;
    }

    const timeDiv = document.createElement('div');
    timeDiv.className = 'chat-message-time';
    const time = messageData.timestamp instanceof Date ? messageData.timestamp : new Date(messageData.timestamp);
    timeDiv.textContent = time.toLocaleTimeString();

    messageDiv.appendChild(senderDiv);
    messageDiv.appendChild(textDiv);
    messageDiv.appendChild(timeDiv);

    log.appendChild(messageDiv);

    // Auto-scroll to bottom - scroll the parent container (.chat-messages)
    const chatContainer = log.parentElement;
    if (chatContainer) {
        chatContainer.scrollTop = chatContainer.scrollHeight;
    }
}

// Retroactively add avatar icons to chat messages that were rendered before
// the chatUsernameMap was populated (e.g. messages arrived before fetchOnlineUsers)
function patchChatMessageAvatars() {
    var log = document.getElementById('chatMessagesLog');
    if (!log) return;
    var senderDivs = log.querySelectorAll('.chat-message-sender[data-sender]');
    for (var i = 0; i < senderDivs.length; i++) {
        var senderDiv = senderDivs[i];
        var sender = senderDiv.getAttribute('data-sender');
        // Skip if already has an avatar img (not just fallback emoji)
        if (senderDiv.querySelector('img')) continue;
        var loginUser = chatUsernameMap[sender] || '';
        if (!loginUser) continue; // Still no mapping, skip
        // Build avatar and prepend
        var avatar = null;
        if (isKeeperChatIdentity(sender) && typeof window.createKeeperAvatarIcon === 'function') {
            avatar = window.createKeeperAvatarIcon(20);
        } else if (typeof window.createPlayerAvatarIcon === 'function') {
            avatar = window.createPlayerAvatarIcon(sender, 20, loginUser);
        }
        if (avatar) {
            avatar.style.display = 'inline-block';
            avatar.style.verticalAlign = 'middle';
            avatar.style.marginRight = '4px';
            senderDiv.insertBefore(avatar, senderDiv.firstChild);
        }
    }
}

// Parse chat messages from server response
// Messages might come bundled with dice rolls in kom=T response
function parseChatMessages(serverText) {
    const messages = [];

    if (!serverText || serverText === 'OK') return messages;


    // Split by newlines to process each line
    const lines = serverText.split('\n').filter(line => line.trim());

    // Get current player name for filtering - use getPlayerName() function
    const currentPlayer = window.getPlayerName();

    for (const line of lines) {

        // Check if this line contains WRITE (chat message)
        // Format: #,player,0,date,time,WRITE,from,to,message
        // Example: #,Dr_Sydney_Duncan,0,22/10/2025 21:07:15,045,WRITE,SL,Dr_Sydney_Duncan,hei hie
        if (line.includes(',WRITE,')) {

            // Split by comma to get fields
            const parts = line.split(',');

            if (parts.length >= 9) {
                // Extract fields
                // Format: #,recipient,0,datetime,milliseconds,WRITE,TO,FROM,message
                // Note: timestamp has comma between seconds and milliseconds
                const targetPlayer = parts[1]; // Who this message is for (in their queue)
                const dateTimeStr = parts[3]; // e.g., "22/10/2025 23:09:17"
                const milliseconds = parts[4]; // e.g., "091"
                const toPlayer = parts[6];   // TO field
                const fromPlayer = parts[7]; // FROM field
                const messageText = parts.slice(8).join(','); // Rejoin in case message has commas
                const trimmedMessage = (messageText || '').trim();

                if (window.ChatE2EE && typeof window.ChatE2EE.consumeControlMessage === 'function') {
                    try {
                        const consumed = window.ChatE2EE.consumeControlMessage(trimmedMessage, {
                            from: fromPlayer,
                            to: toPlayer,
                            target: targetPlayer,
                            isHistory: false
                        });
                        if (consumed) {
                            continue;
                        }
                    } catch (e) {
                        // Ignore control message parse errors.
                    }
                }

                //     targetPlayer,
                //     from: fromPlayer,
                //     to: toPlayer,
                //     message: messageText,
                //     currentPlayer
                // });

                // Only show messages intended for this player or sent by this player
                if (targetPlayer === currentPlayer) {
                    // This message is in our queue - it's for us
                    if (fromPlayer !== currentPlayer) {
                        // Message from someone else to us
                        // Parse date format: DD/MM/YYYY HH:MM:SS (in dateTimeStr) + milliseconds
                        let timestamp = new Date();
                        if (dateTimeStr) {
                            try {
                                // Split date and time: "22/10/2025 23:09:17"
                                const [datePart, timePart] = dateTimeStr.split(' ');

                                if (datePart && timePart) {
                                    // Convert DD/MM/YYYY to YYYY-MM-DD
                                    const dateParts = datePart.split('/');
                                    if (dateParts.length === 3) {
                                        const isoDate = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;
                                        const isoString = `${isoDate}T${timePart}`;
                                        timestamp = new Date(isoString);
                                    }
                                }
                            } catch (e) {
                            }
                        }

                        messages.push({
                            sender: fromPlayer,
                            message: trimmedMessage,
                            timestamp: timestamp,
                            isSent: false
                        });
                    } else {
                    }
                } else {
                }
            }
        }
    }

    return messages;
}

// Check for and display incoming chat messages
function checkForIncomingMessages(serverText, showPopups = true) {
    const messages = parseChatMessages(serverText);

    if (messages.length > 0) {
        messages.forEach(msg => {
            displayChatMessage(msg);

            // Only show popups for new messages (not history)
            if (showPopups) {
                // Show popup notification for incoming message
                showChatMessagePopup(msg);

                // Show button notification if chat panel is closed
                const chatPanel = document.getElementById('chatPanel');
                if (chatPanel && !chatPanel.classList.contains('open')) {
                    showChatNotification(msg);
                }
            }
        });
    }
}

// Show popup notification for incoming chat message
function showChatMessagePopup(messageData) {
    // Skip sync-related messages - these should never show as popups
    const rawMsg = messageData.message || '';
    if (rawMsg.startsWith('SHEET_SYNC_CHUNK:') ||
        rawMsg.startsWith('SHEET_SYNC_SIGNAL:') ||
        rawMsg.startsWith('SHEET_SYNC_COMPRESSED:') ||
        rawMsg.startsWith('SHEET_SYNC:') ||
        rawMsg.startsWith('HANDOUT_CHUNK:') ||
        rawMsg.startsWith('HANDOUT:') ||
        rawMsg.startsWith('HOUSE_RULES:') ||
        rawMsg.startsWith('E2EE_KEYV1:') ||
        rawMsg.startsWith('E2EE_KEYREQV1:') ||
        rawMsg.startsWith('WALLPAPER_SUGGEST:')) {
        return;
    }

    const renderMsg = (window.ChatE2EE && typeof window.ChatE2EE.getRenderableText === 'function')
        ? window.ChatE2EE.getRenderableText(rawMsg)
        : rawMsg;
    if (renderMsg.startsWith('__CHAT_E2EE_PEER_TEST__')) {
        return;
    }

    // Check if this is a message TO the Keeper (SL) - these are important and should always show as popups
    const isKeeperMessage = isKeeperChatIdentity(messageData.to);
    const isKeeper = typeof window.isKeeperMode === 'function' && window.isKeeperMode();

    // For keeper messages (TO='SL'), skip the chat panel check - always show popup
    // This ensures important player alerts (SAN loss, HP critical, insanity, etc.) are never missed
    if (!(isKeeper && isKeeperMessage)) {
        // Check if Chat panel is open and not minimized (only for non-keeper-targeted messages)
        const chatPanel = document.getElementById('chatPanel');

        if (chatPanel) {
            const computedStyle = window.getComputedStyle(chatPanel);
            const isDisplayed = computedStyle.display !== 'none';
            const hasOpenClass = chatPanel.classList.contains('open');
            const isMinimized = chatPanel.classList.contains('minimized');

            // Suppress popup ONLY if chat panel is truly visible AND has open class AND not minimized
            if (isDisplayed && hasOpenClass && !isMinimized) {
                return; // Don't show popup - message will appear in chat panel
            }
        }
    }

    // Check if this is a sheet request (player mode only)
    if (!window.isKeeperMode() && rawMsg === 'SHEET_REQUEST') {
        // Keeper is requesting our sheet - send it automatically
        manualSendSheetToKeeper();
        // Don't show a popup for this
        return;
    }

    // Calculate position for notification (use existing notification stack system)
    let topPosition = NOTIFICATION_START_TOP;
    if (notificationStack.length > 0) {
        const lastNotif = notificationStack[notificationStack.length - 1];
        const lastRect = lastNotif.getBoundingClientRect();
        topPosition = parseInt(lastNotif.style.top) + lastRect.height + NOTIFICATION_SPACING;
    }

    // Detect if this is an initiative request
    // Note: Server encodes + as \p, so we need to check for both encoded and decoded versions
    const isInitiativeRequest = rawMsg && rawMsg.includes('INITIATIVE REQUEST');
    const hasD100Half = isInitiativeRequest && (rawMsg.includes('DEX+1d100/2') || rawMsg.includes('DEX\\p1d100/2'));
    const hasD10 = isInitiativeRequest && (rawMsg.includes('DEX+1d10') || rawMsg.includes('DEX\\p1d10'));
    const isDEXOnly = isInitiativeRequest && rawMsg.includes('DEX for initiative') && !hasD100Half && !hasD10;

    const notification = document.createElement('div');
    notification.className = 'chat-message-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${isInitiativeRequest ? '#FF9800' : '#2196F3'};
        color: white;
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 200001;
        font-size: 14px;
        max-width: 400px;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
        cursor: ${isInitiativeRequest ? 'default' : 'pointer'};
    `;

    // Single line format: "💬 SL: message text"
    const contentSpan = document.createElement('div');
    contentSpan.style.fontWeight = 'bold';
    contentSpan.style.marginBottom = isInitiativeRequest ? '12px' : '0';

    // Simplify initiative request message
    // Convert session name to display name (underscores → spaces)
    const senderDisplay = chatSenderLabel(messageData.from, messageData.senderLogin);
    const setPopupText = text => {
        const attachment = parseChatAttachmentPayload(text);
        const summary = attachment
            ? `[Encrypted Attachment] ${attachment.filename || attachment.name || 'file'} (${chatFormatBytes(attachment.size || 0)})`
            : text;
        contentSpan.textContent = `💬 ${senderDisplay}: ${summary}`;
    };
    if (isInitiativeRequest) {
        const requestType = hasD100Half ? 'DEX+1d100/2' : (hasD10 ? 'DEX+1d10' : 'DEX');
        contentSpan.textContent = `⚔️ ${senderDisplay}: Initiative Request (${requestType})`;
    } else {
        setPopupText(renderMsg);
        if (window.ChatE2EE?.isEncryptedMessage(rawMsg)) {
            const refresh = () => {
                if (notification.isConnected) setPopupText(window.ChatE2EE.getRenderableText(rawMsg));
            };
            window.addEventListener('chat-e2ee-cache-updated', refresh);
            setTimeout(() => window.removeEventListener('chat-e2ee-cache-updated', refresh), 5000);
        }
    }

    notification.appendChild(contentSpan);

    // Add action buttons for initiative requests
    if (isInitiativeRequest) {
        const buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = `
            display: flex;
            gap: 8px;
            margin-top: 8px;
        `;

        if (hasD100Half || hasD10) {
            // Button for DEX+bonus
            const bonusLabel = hasD100Half ? 'DEX+1d100/2' : 'DEX+1d10';
            const rollButton = document.createElement('button');
            rollButton.textContent = `🎲 Roll ${bonusLabel}`;
            rollButton.style.cssText = `
                flex: 1;
                padding: 8px 16px;
                background: #4CAF50;
                color: white;
                border: none;
                border-radius: 4px;
                font-size: 13px;
                font-weight: bold;
                cursor: pointer;
                transition: background 0.2s;
            `;
            rollButton.onmouseover = () => rollButton.style.background = '#45a049';
            rollButton.onmouseout = () => rollButton.style.background = '#4CAF50';
            rollButton.onclick = async (e) => {
                e.stopPropagation();
                await window.rollInitiativeDEXd10(hasD100Half);
                notification.remove();
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            };
            buttonContainer.appendChild(rollButton);
        } else {
            // Default to DEX only button (fallback if specific type not detected)
            const rollButton = document.createElement('button');
            rollButton.textContent = '🎲 Roll DEX';
            rollButton.style.cssText = `
                flex: 1;
                padding: 8px 16px;
                background: #4CAF50;
                color: white;
                border: none;
                border-radius: 4px;
                font-size: 13px;
                font-weight: bold;
                cursor: pointer;
                transition: background 0.2s;
            `;
            rollButton.onmouseover = () => rollButton.style.background = '#45a049';
            rollButton.onmouseout = () => rollButton.style.background = '#4CAF50';
            rollButton.onclick = async (e) => {
                e.stopPropagation();
                await window.rollInitiativeDEX();
                notification.remove();
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            };
            buttonContainer.appendChild(rollButton);
        }

        // Add dismiss button
        const dismissButton = document.createElement('button');
        dismissButton.textContent = '✕';
        dismissButton.style.cssText = `
            padding: 8px 16px;
            background: rgba(255,255,255,0.2);
            color: white;
            border: none;
            border-radius: 4px;
            font-size: 13px;
            font-weight: bold;
            cursor: pointer;
            transition: background 0.2s;
        `;
        dismissButton.onmouseover = () => dismissButton.style.background = 'rgba(255,255,255,0.3)';
        dismissButton.onmouseout = () => dismissButton.style.background = 'rgba(255,255,255,0.2)';
        dismissButton.onclick = (e) => {
            e.stopPropagation();
            notification.remove();
            notificationStack = notificationStack.filter(n => n !== notification);
            repositionNotifications();
        };
        buttonContainer.appendChild(dismissButton);

        notification.appendChild(buttonContainer);
    } else {
        // Click to open chat panel (only for non-initiative messages)
        notification.addEventListener('click', () => {
            const chatPanel = document.getElementById('chatPanel');
            if (chatPanel && !chatPanel.classList.contains('open')) {
                toggleChat();
            }
            notification.remove();
            notificationStack = notificationStack.filter(n => n !== notification);
        });
    }

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Auto-remove after longer time for initiative requests (15 seconds), shorter for regular messages (5 seconds)
    const autoRemoveDelay = isInitiativeRequest ? 15000 : 5000;
    setTimeout(() => {
        if (document.body.contains(notification)) {
            notification.style.opacity = '0';
            notification.style.transform = 'translateX(100%)';
            setTimeout(() => {
                notification.remove();
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }, 300);
        }
    }, autoRemoveDelay);
}

// Show notification for new chat message (button flash)
function showChatNotification(messageData) {
    const toggleBtn = document.getElementById('toggleChat');
    if (toggleBtn) {
        // Flash the chat button
        const originalText = toggleBtn.textContent;
        toggleBtn.textContent = '💬 New Message!';
        toggleBtn.style.background = '#4CAF50';
        toggleBtn.style.color = 'white';

        setTimeout(() => {
            toggleBtn.textContent = originalText;
            toggleBtn.style.background = '';
            toggleBtn.style.color = '';
        }, 3000);
    }
}

// Reposition notifications after one is removed
function repositionNotifications() {
    let currentTop = NOTIFICATION_START_TOP;
    notificationStack = notificationStack.filter(notif => document.body.contains(notif));
    notificationStack.forEach(notif => {
        notif.style.top = currentTop + 'px';
        const rect = notif.getBoundingClientRect();
        currentTop += rect.height + NOTIFICATION_SPACING;
    });
}

// Fetch online users from server via WebSocket
async function fetchOnlineUsers() {
    try {
        const keeperMode = window.isKeeperMode();

        if (keeperMode) {
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
            if (!isLoggedIn) {
                alert('Please log in first');
                return;
            }
        } else {
            const playerName = window.getPlayerName();
            if (!playerName) {
                alert('Please enter player name first');
                return;
            }
        }

        // Fetch user list via WebSocket (replaces HTTP kom=U)
        const result = await window.TSimWebSocket.userList(true);

        if (result && result.data) {
            const text = result.data;
            // Filter self by session aliases.
            // Keeper mode: only 'SL' — do NOT add getPlayerName() because the sheet
            // may show a player's character name, which would filter that player.
            // Player mode: use character name as session identity.
            const myNames = [];
            if (keeperMode) {
                myNames.push('SL');
            } else {
                const currentSessionName = normalizeSessionName(window.getPlayerName());
                if (currentSessionName) myNames.push(currentSessionName);
            }
            parseAndDisplayOnlineUsers(text, myNames, result.chatAccounts);
        } else {
            alert('Failed to fetch online users');
        }
    } catch (error) {
        alert('Error fetching users: ' + error.message);
    }
}

// Parse and display online users from kom=U response.
// selfSessionNames: one or more session aliases for self (e.g. ['SL', 'NewChar']).
function parseAndDisplayOnlineUsers(responseText, selfSessionNames, chatAccounts) {
    const usersList = document.getElementById('onlineUsersList');
    const usersContent = document.getElementById('onlineUsersContent');
    const recipientDatalist = document.getElementById('chatRecipientList');
    const selfNamesSet = buildSelfSessionNameSet(selfSessionNames);

    if (!responseText || responseText === 'OK') {
        usersContent.innerHTML = '<div style="color: #666; font-style: italic;">No users found</div>';
        usersList.style.display = 'block';
        return;
    }

    const normalizeWhoUsername = function(value, isFirstRow, responseStartsWithOk) {
        let raw = (value || '').toString().trim();
        raw = raw.replace(/^OK:\s*/i, '').replace(/^OK\s+/i, '');
        if (isFirstRow && responseStartsWithOk && /^OK[a-z]/.test(raw)) {
            raw = raw.substring(2);
        }
        const roleSuffixMatch = raw.match(/^([A-Za-z0-9._-]+)\s*(?:[:|\/\\]|[\s_-]+)\s*(GM|SL|PLAYER)\s*$/i);
        if (roleSuffixMatch && roleSuffixMatch[1]) {
            raw = roleSuffixMatch[1];
        } else {
            const rolePrefixMatch = raw.match(/^(GM|SL|PLAYER)\s*(?:[:|\/\\]|[\s_-]+)\s*([A-Za-z0-9._-]+)\s*$/i);
            if (rolePrefixMatch && rolePrefixMatch[2]) {
                raw = rolePrefixMatch[2];
            }
        }
        try {
            const storedSelf = (appStorage.getItem('coc_login_username') || '').toString().trim();
            if (storedSelf && /^([A-Za-z0-9._-]+)GM$/i.test(raw)) {
                const base = raw.substring(0, raw.length - 2);
                if (base && base.toLowerCase() === storedSelf.toLowerCase()) {
                    raw = storedSelf;
                }
            }
        } catch (e) {
            // Ignore localStorage issues.
        }
        const compactRoleMatch = raw.match(/^([A-Za-z0-9._-]+)(GM|SL|PLAYER)$/i);
        if (compactRoleMatch && compactRoleMatch[1]) {
            const base = compactRoleMatch[1];
            const role = (compactRoleMatch[2] || '').toUpperCase();
            const gmMode = !!(
                window.loginManager &&
                typeof window.loginManager.isGM === 'function' &&
                window.loginManager.isGM()
            );
            if (role === 'PLAYER' || (gmMode && (role === 'GM' || role === 'SL'))) {
                raw = base;
            }
        }
        const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '');
        const upper = safe.toUpperCase();
        if (!safe || safe === '-' || upper === 'OK' || upper === 'SL' || upper === 'GM' || upper === 'PLAYER') return '';
        return safe;
    };

    // Server response: columns joined by <BR><BR>.
    // detailed=1: 6 columns (Names, Seconds, Status, IPs, Browsers, Usernames)
    // CRITICAL: Do NOT filter the column split — empty columns (e.g. IPs) must
    // preserve their index so username always stays at column 5.
    const normalizedWhoText = responseText
        .replace(/<br\s*\/?>/gi, '<BR>')
        .replace(/\r?\n/g, '');
    const responseStartsWithOk = /^\s*OK/i.test(normalizedWhoText);
    const columns = normalizedWhoText.split('<BR><BR>');
    // Find first non-empty column (skip leading empty splits)
    let colOffset = 0;
    while (colOffset < columns.length && !columns[colOffset].trim()) colOffset++;
    if (columns.length - colOffset < 5) {
        usersContent.innerHTML = '<div style="color: #666; font-style: italic;">No users found</div>';
        usersList.style.display = 'block';
        return;
    }

    // Parse each column by fixed position — indices stay aligned across all columns.
    const nameCol = (columns[colOffset + 0] || '').split('<BR>');
    const secondsCol = (columns[colOffset + 1] || '').split('<BR>');
    const statusCol = (columns[colOffset + 2] || '').split('<BR>');
    const ipCol = (columns[colOffset + 3] || '').split('<BR>');
    const browserCol = (columns[colOffset + 4] || '').split('<BR>');
    const usernameCol = columns.length - colOffset >= 6 ? (columns[colOffset + 5] || '').split('<BR>') : [];

    const numUsers = nameCol.length;
    const users = [];

    for (let i = 0; i < numUsers; i++) {
        let name = (nameCol[i] || '').toString().trim();
        if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(name)) {
            name = name.substring(2);
        }
        const username = normalizeWhoUsername(usernameCol[i] || '', i === 0, responseStartsWithOk);

        if (name) {
            users.push({
                name: name.trim(),
                seconds: parseInt(secondsCol[i] || '0'),
                online: (statusCol[i] || '0') === '1',
                ip: (ipCol[i] || '').trim(),
                browser: (browserCol[i] || '').trim(),
                username: username || ''
            });
        }
    }


    // Add the login username itself as a self session name.
    // The keeper may have sessions named after their login (e.g. session 'testkeeper'
    // when logged in as 'testkeeper'). This does NOT use the WHO username column
    // (which can be misaligned) — just the stored login credential.
    try {
        const selfLogin = (appStorage.getItem('coc_login_username') || '').trim();
        if (selfLogin) selfNamesSet.add(selfLogin.toUpperCase());
    } catch (e) {}
    if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
        try {
            const mgrLogin = (window.loginManager.getUsername() || '').trim();
            if (mgrLogin) selfNamesSet.add(mgrLogin.toUpperCase());
        } catch (e) {}
    }

    // Build complete user list: online users + all known players from keeper list
    const ONE_HOUR = 60 * 60 * 1000;
    const FOUR_HOURS = 4 * 60 * 60 * 1000;
    const now = Date.now();
    const allUsers = [];
    const addedToDisplay = new Set();

    // Expose parsed WHO user list globally so all panels use the same data
    window.lastWhoUsers = users.slice();

    // First add online users from server — cache username mapping for all panels
    users.forEach(user => {
        if (user.username) {
            chatUsernameMap[user.name] = user.username;
            try { appStorage.setItem('coc_session_to_login_' + user.name, user.username); } catch (e) {}
        }
        addedToDisplay.add(user.name);
        allUsers.push({
            name: user.name,
            username: user.username,
            isOnline: user.online,
            isActive: user.online,
            isRecent: true,
            browser: user.browser,
            seconds: user.seconds
        });
    });

    // Retroactively patch avatars on chat messages that were rendered before map was ready
    patchChatMessageAvatars();

    // WHO includes character aliases, duplicate browser tags and sessions outside the game.
    // Keep it for the shared lookup, but address in-game chat by authenticated account.
    const accountList = Array.isArray(chatAccounts);
    if (accountList) {
        selfNamesSet.clear();
        selfNamesSet.add(normalizeSessionName(window.loginManager?.getUsername?.()).toUpperCase());
        allUsers.length = 0;
        for (const login of chatAccounts) {
            if (!login || /^(all|sl|keeper)$/i.test(login)) continue;
            allUsers.push({name:login, username:login, online:true, isOnline:true, isActive:true, isRecent:true});
        }
    }

    // Then add known players from keeper list who aren't already shown.
    // Dedup by BOTH session name AND display name — prevents stale keeper list entries
    // from appearing alongside current WHO entries for the same player.
    const playerListKey = 'coc_keeper_player_list';
    const storedPlayerList = appStorage.getItem(playerListKey);
    const addedDisplayNames = new Set();
    // Collect display names already shown from WHO entries
    users.forEach(user => {
        const dn = getChatParticipantDisplayName(user.name);
        if (dn) addedDisplayNames.add(dn.toUpperCase());
        // Also add the session name with underscores replaced (raw display fallback)
        const rawDn = (user.name || '').replace(/_/g, ' ').toUpperCase();
        if (rawDn) addedDisplayNames.add(rawDn);
    });
    if (storedPlayerList && !accountList) {
        try {
            const sessionNames = JSON.parse(storedPlayerList);
            sessionNames.forEach(sessionName => {
                if (sessionName === 'SL' || addedToDisplay.has(sessionName)) return;
                // Skip entries that are self (expanded to include all keeper sessions)
                if (selfNamesSet.has(sessionName.toUpperCase())) return;

                // Check if this keeper list entry maps to the same display name
                // as an already-shown WHO entry — if so, skip it (WHO data is current)
                const displayName = getChatParticipantDisplayName(sessionName);
                const dnUpper = (displayName || '').toUpperCase();
                const rawDnUpper = (sessionName || '').replace(/_/g, ' ').toUpperCase();
                if (dnUpper && addedDisplayNames.has(dnUpper)) return;
                if (rawDnUpper && addedDisplayNames.has(rawDnUpper)) return;

                addedToDisplay.add(sessionName);
                if (dnUpper) addedDisplayNames.add(dnUpper);
                if (rawDnUpper) addedDisplayNames.add(rawDnUpper);

                // Check activity timestamp
                const activityKey = 'coc_player_activity_' + sessionName;
                const lastActivity = parseInt(appStorage.getItem(activityKey)) || 0;
                const timeSinceActivity = now - lastActivity;

                allUsers.push({
                    name: sessionName,
                    isOnline: false,
                    isActive: timeSinceActivity < ONE_HOUR,
                    isRecent: timeSinceActivity < FOUR_HOURS,
                    browser: null,
                    seconds: Math.floor(timeSinceActivity / 1000)
                });
            });
        } catch (e) {
            // Ignore parse errors
        }
    }

    // Sort: online first, then active, then recent, then by name
    allUsers.sort((a, b) => {
        if (a.isOnline !== b.isOnline) return b.isOnline ? 1 : -1;
        if (a.isActive !== b.isActive) return b.isActive ? 1 : -1;
        if (a.isRecent !== b.isRecent) return b.isRecent ? 1 : -1;
        return a.name.localeCompare(b.name);
    });

    // Display all users with status indicators (skip self).
    // WHO session names are the authoritative display names — show them directly.
    try {
    usersContent.innerHTML = '';
    const shownRecipientTargets = new Set();
    let shownOfflineDivider = false;

    allUsers.forEach(user => {
        if (isSelfSessionName(user.name, selfNamesSet)) return;
        if (shouldHideRecipientWhenInactive(user.name, !!user.isActive)) return;
        const recipientTarget = getChatRecipientTargetSession(user.username || user.name);
        const recipientValue = (recipientTarget && recipientTarget.toUpperCase() === 'SL')
            ? 'Keeper'
            : recipientTarget;
        const recipientTargetKey = (recipientTarget || '').toUpperCase();
        if (!recipientTargetKey) return;
        if (shownRecipientTargets.has(recipientTargetKey)) return;
        shownRecipientTargets.add(recipientTargetKey);

        if (!user.isOnline && !shownOfflineDivider) {
            shownOfflineDivider = true;
            const divider = document.createElement('div');
            divider.style.cssText = 'padding: 2px 4px; margin: 4px 0 2px; font-size: 10px; color: #888; border-top: 1px solid #444;';
            divider.textContent = 'Offline';
            usersContent.appendChild(divider);
        }

        const userDiv = document.createElement('div');
        const statusClass = user.isOnline ? 'online' : (user.isActive ? 'active' : (user.isRecent ? 'recent' : 'offline'));
        userDiv.className = 'user-item ' + statusClass;
        userDiv.style.display = 'flex';
        userDiv.style.alignItems = 'center';
        userDiv.style.gap = '4px';

        let avatar = null;
        try {
            if (isKeeperChatIdentity(user.name) && window.createKeeperAvatarIcon) {
                avatar = window.createKeeperAvatarIcon(18);
            } else if (window.createPlayerAvatarIcon) {
                avatar = window.createPlayerAvatarIcon(user.name, 18, user.username);
            }
        } catch (e) {}
        if (avatar) userDiv.appendChild(avatar);

        // Display name = WHO first column (session name, underscores → spaces).
        // Login name = WHO last column (username from detailed=1) shown in parentheses.
        const nameSpan = document.createElement('span');
        const whoDisplayName = isKeeperChatIdentity(user.name)
            ? 'Keeper'
            : (user.name || '').replace(/_/g, ' ');
        const loginName = user.username || '';
        if (accountList) {
            nameSpan.textContent = loginName;
        } else if (loginName && !isKeeperChatIdentity(user.name)) {
            const display = document.createElement('strong');
            display.textContent = whoDisplayName || recipientValue;
            nameSpan.append(display, ' (' + loginName + ')');
        } else {
            nameSpan.textContent = whoDisplayName || recipientValue || 'Unknown';
        }
        userDiv.appendChild(nameSpan);

        userDiv.addEventListener('click', () => {
            const recipientInput = document.getElementById('chatRecipient');
            if (recipientInput) {
                recipientInput.value = recipientValue || '';
            }
        });

        usersContent.appendChild(userDiv);
    });
    } catch (e) { /* visual list error — continue to datalist */ }

    // Update datalist with online users AND all known players from keeper list.
    // Keeper doesn't need an explicit Keeper option (that's themselves).
    if (recipientDatalist) {
        const isKeeper = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
        if (isKeeper) {
            recipientDatalist.innerHTML = '<option value="ALL">Everyone</option>';
        } else {
            recipientDatalist.innerHTML = '<option value="ALL">Everyone</option><option value="Keeper">Keeper</option>';
        }

        // Use the same target as a click on the visible list.
        const addedNames = new Set(['ALL', 'SL']);
        selfNamesSet.forEach(name => addedNames.add(name));
        (accountList ? allUsers : users).forEach(user => {
            if (shouldHideRecipientWhenInactive(user.name, !!user.online)) return;
            const recipientValue = getChatRecipientTargetSession(user.username || user.name);
            if (recipientValue && !addedNames.has(recipientValue.toUpperCase())) {
                const option = document.createElement('option');
                option.value = (recipientValue.toUpperCase() === 'SL') ? 'Keeper' : recipientValue;
                // Label = WHO display name + login name
                const whoLabel = (user.name || '').replace(/_/g, ' ');
                const loginLabel = user.username || '';
                if (loginLabel) {
                    option.label = whoLabel + ' (' + loginLabel + ')';
                } else if (whoLabel && whoLabel !== recipientValue) {
                    option.label = whoLabel;
                }
                recipientDatalist.appendChild(option);
                addedNames.add(recipientValue.toUpperCase());
            }
        });

        // Also add all known players from keeper list (they might be offline but can still receive messages when they reconnect)
        // Note: playerListKey already declared above for display list
        const storedListForDatalist = appStorage.getItem(playerListKey);
        if (storedListForDatalist && !accountList) {
            try {
                const sessionNames = JSON.parse(storedListForDatalist);
                sessionNames.forEach(name => {
                    const activityKey = 'coc_player_activity_' + name;
                    const lastActivity = parseInt(appStorage.getItem(activityKey), 10) || 0;
                    const isActive = (Date.now() - lastActivity) < (60 * 60 * 1000);
                    if (shouldHideRecipientWhenInactive(name, isActive)) return;
                    const recipientValue = getChatRecipientTargetSession(name);
                    if (recipientValue && !addedNames.has(recipientValue.toUpperCase())) {
                        const option = document.createElement('option');
                        option.value = (recipientValue.toUpperCase() === 'SL') ? 'Keeper' : recipientValue;
                        recipientDatalist.appendChild(option);
                        addedNames.add(recipientValue.toUpperCase());
                    }
                });
            } catch (e) {
                // Ignore parse errors
            }
        }
    }

    // Show the users list
    usersList.style.display = 'block';

    if (window.ChatE2EE && typeof window.ChatE2EE.maybeAnnouncePublicKey === 'function') {
        try {
            window.ChatE2EE.maybeAnnouncePublicKey('ALL');
        } catch (e) {
            // ignore key announcement errors
        }
    }
}

// Continuous polling for incoming chat messages (for players)
let isPollingForMessages = false;
let currentPollingPlayerName = null;

// function startMessagePolling() - MOVED TO NetworkManager (js/core/network.js)

// Clear dice log
function clearDiceLog() {
    const log = document.getElementById('diceResultsLog');
    if (!log) return;
    log.innerHTML = '';
}

// Clear server log (send "log clear" command to kom-T server)
async function clearServerLog() {
    const playerName = window.getPlayerName();
    const serverURL = window.getDiceServerURL();
    const diceSystem = window.getDiceSystem();
    const browserTag = window.getBrowserTag();
    const keeperMode = window.isKeeperMode();

    // Check login status for keeper mode
    if (keeperMode) {
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            showCustomAlert('Please log in first', {
                title: 'Login Required',
                type: 'warning',
                icon: '🔐'
            });
            return;
        }
    }

    // Confirm before clearing
    const confirmClear = await showCustomConfirm('Clear server log?\n\nThis will clear the roll history on the server for your current session.', {
        title: 'Clear Server Log',
        type: 'warning',
        icon: '🧹',
        confirmText: 'Clear',
        cancelText: 'Cancel',
        confirmDanger: true
    });
    if (!confirmClear) {
        return;
    }

    try {
        // Send log clear via WebSocket
        const sent = window.TSimWebSocket && window.TSimWebSocket.logClear();

        if (sent) {
            // Show success notification
            const notification = document.createElement('div');
            notification.className = 'skill-roll-notification';
            notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #4CAF50; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
            notification.textContent = '🧹 Server log cleared successfully';
            document.body.appendChild(notification);

            setTimeout(() => {
                notification.remove();
            }, 3000);

            // Clear local dice log as well
            clearDiceLog();

            // Clear local roll history
            diceRollHistory = [];
        } else {
            throw new Error('WebSocket not connected');
        }
    } catch (error) {
        alert('Error clearing server log: ' + error.message);
    }
}

// loadRollHistory is now defined exclusively in player-rolls.js
// (removed duplicate that had problematic extra kom=R reset and no panel refresh)

// Start player polling on page load
window.addEventListener('load', () => {
    if (!window.isKeeperMode()) {
        // Start polling for incoming chat messages (players only)
        // Keeper mode uses long-polling which already checks for messages
        if (window.networkManager) setTimeout(() => window.networkManager.startPolling(), 500);
    }
});

// Raw Command Mode functions (smart: close if at front, bring to front if behind, open if closed)
function toggleRawCommand() {
    const panel = document.getElementById('rawCommandPanel');
    const iframe = document.getElementById('rawCommandIframe');

    if (!panel) {
        return;
    }

    const isOpen = panel.classList.contains('open');

    if (isOpen) {
        // Panel is open - check if at front
        if (typeof window.isPanelAtFront === 'function' && !window.isPanelAtFront(panel)) {
            // Not at front - just bring to front, don't close
            if (window.bringToFront) window.bringToFront(panel);
            return;
        }

        // At front (or no smart toggle support) - close it
        panel.classList.remove('open');
        panel.classList.remove('minimized');
        panel.style.display = 'none';
        // Restore content visibility
        const content = panel.querySelector('.raw-command-content');
        if (content) {
            content.style.display = '';
        }
        const minimizeBtn = panel.querySelector('.btn-minimize');
        if (minimizeBtn) {
            minimizeBtn.textContent = '−';
            minimizeBtn.title = 'Minimize';
        }
        // Clear iframe when closing for security
        if (iframe) {
            iframe.src = 'about:blank';
        }
    } else {
        // Panel is closed - open it
        panel.classList.add('open');
        panel.style.display = 'block';

        // Bring panel to front
        if (window.bringToFront) {
            window.bringToFront(panel);
        }

        // Raw Command Mode should use the actual keeper port/session only.
        // GM privileges on player port must still stay on the current player port.
        const currentPort = String(window.location.port || '');
        const isKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(currentPort)
            : currentPort === '8082' || currentPort === '18082';

        // Get login elements
        const loginDiv = document.getElementById('rawCommandLogin');

        if (iframe) {
            const originURL = `${window.location.protocol}//${window.location.hostname}${window.location.port ? (':' + window.location.port) : ''}/`;
            if (isKeeperPort) {
                // Keeper mode: Hide login div
                if (loginDiv) {
                    loginDiv.style.display = 'none';
                }

                // Get system parameters
                const diceSystem = window.getDiceSystem();
                const browserTag = window.getBrowserTag();
                const timestamp = Date.now();

                // On the real keeper port, load the interactive SL page on the current origin.
                iframe.src = `${originURL}?system=${encodeURIComponent(diceSystem)}&tid=${timestamp}&browsertag=${encodeURIComponent(browserTag || '')}`;
            } else {
                // Player mode: Hide login div
                if (loginDiv) {
                    loginDiv.style.display = 'none';
                }

                // Raw Command Mode on the player port should seed the legacy page
                // with the visible player/character identity, not the keeper identity.
                // GM users on 18081 are still players in this UI.
                let playerName = (typeof window.getPlayerName === 'function'
                    ? window.getPlayerName()
                    : '')
                    || (typeof window.getCharacterName === 'function'
                        ? window.getCharacterName()
                        : '')
                    || (window.loginManager && typeof window.loginManager.getUsername === 'function'
                        ? window.loginManager.getUsername()
                        : '')
                    || 'Player';
                const normalizedPlayerName = String(playerName || '').trim().toUpperCase();
                if (normalizedPlayerName === 'SL' && window.loginManager && typeof window.loginManager.getUsername === 'function') {
                    const loginUsername = String(window.loginManager.getUsername() || '').trim();
                    if (loginUsername && loginUsername.toUpperCase() !== 'SL') {
                        playerName = loginUsername;
                    }
                }
                const rawPlayerMode = !!(window.loginManager
                    && typeof window.loginManager.isGM === 'function'
                    && window.loginManager.isGM());
                const diceSystem = window.getDiceSystem();
                const browserTag = window.getBrowserTag();
                const timestamp = Date.now();

                // On player port, load the interactive player page on the current origin.
                iframe.src = `${originURL}?navn=${encodeURIComponent(playerName)}&system=${encodeURIComponent(diceSystem)}&tid=${timestamp}&browsertag=${encodeURIComponent(browserTag || '')}${rawPlayerMode ? '&rawplayer=1' : ''}`;
            }
        }
    }

    // Save window state
    if (typeof window.saveWindowState === 'function') {
        window.saveWindowState('rawCommandPanel');
    }
}

document.addEventListener('DOMContentLoaded', async () => {



    // Raw Command Mode toggle
    const toggleRawBtn = document.getElementById('toggleRawCommand');
    if (toggleRawBtn) {
        toggleRawBtn.addEventListener('click', () => {
            toggleRawCommand();
        });
    } else {
    }

    // Close Raw Command button
    const closeRawBtn = document.getElementById('closeRawCommand');
    if (closeRawBtn) {
        closeRawBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const panel = document.getElementById('rawCommandPanel');
            if (typeof window.closePanel === 'function' && panel) {
                window.closePanel(panel);
            } else {
                toggleRawCommand();
            }
        }, true); // Use capture phase
    }

    // Raw Command login button
    const rawLoginBtn = document.getElementById('rawLoginBtn');
    if (rawLoginBtn) {
        rawLoginBtn.addEventListener('click', () => {
            const passwordInput = document.getElementById('rawPasswordInput');
            if (passwordInput && passwordInput.value) {
                // Note: Due to cross-origin restrictions, we cannot programmatically
                // submit credentials to the iframe. User must manually enter password
                // in the server interface loaded in the iframe.
                alert('Please enter this password in the server login field below.');
            } else {
                alert('Please enter a password first.');
            }
        });
    }

    // Toggle front page sheet button
    const toggleSheetFrontBtn = document.getElementById('toggleSheetFront');
    if (toggleSheetFrontBtn) {
        toggleSheetFrontBtn.addEventListener('click', () => {
            const sheetContainer = document.getElementById('sheetContainerFront');
            const isHidden = sheetContainer && sheetContainer.style.display === 'none';
            const isCharacterType = window.currentSheetType === 'character';

            // If character sheet front is visible, hide it
            if (isCharacterType && !isHidden) {
                sheetContainer.style.display = 'none';
            } else {
                // Close combat panel if open (sheet-fields needs to be in frontPage)
                var combatPanel = document.getElementById('combatPanel');
                if (combatPanel && combatPanel.classList.contains('open')) {
                    if (typeof window.closeCombatPanelFull === 'function') window.closeCombatPanelFull();
                }

                // Otherwise, switch to character type and show front
                if (window.currentSheetType === 'monster') {
                    switchSheetType('character');
                }
                if (sheetContainer) {
                    // Setup front page dimensions and structure (same logic as back sheet)
                    const backSheet = document.getElementById('sheetContainerBack');
                    const frontPage = document.getElementById('frontPage');
                    const contentWrapper = sheetContainer.querySelector('.sheet-content-wrapper');

                    // If back sheet is visible, copy its dimensions (offset position)
                    if (backSheet && window.getComputedStyle(backSheet).display !== 'none') {
                        const backLeft = parseInt(backSheet.style.left) || 0;
                        const backTop = parseInt(backSheet.style.top) || 0;
                        sheetContainer.style.left = (backLeft + 40) + 'px';
                        sheetContainer.style.top = (backTop + 40) + 'px';
                        sheetContainer.style.width = backSheet.style.width;
                        sheetContainer.style.height = backSheet.style.height;
                        sheetContainer.style.maxWidth = backSheet.style.maxWidth;
                        sheetContainer.style.transform = backSheet.style.transform;
                        sheetContainer.style.position = backSheet.style.position;

                        const sheetWidth = parseInt(backSheet.style.width);
                        const sheetHeight = parseInt(backSheet.style.height);

                        if (frontPage && sheetWidth && sheetHeight) {
                            frontPage.classList.add('active');
                            frontPage.style.width = sheetWidth + 'px';
                            frontPage.style.height = sheetHeight + 'px';

                            const img = frontPage.querySelector('.sheet-background img');
                            const background = frontPage.querySelector('.sheet-background');
                            if (img) {
                                img.style.width = sheetWidth + 'px';
                                img.style.maxWidth = 'none';
                                img.style.minWidth = sheetWidth + 'px';
                                img.style.height = 'auto';
                                img.style.display = 'block';
                            }
                            if (background) {
                                background.style.width = sheetWidth + 'px';
                                background.style.height = sheetHeight + 'px';
                            }
                        }

                        if (contentWrapper && sheetWidth && sheetHeight) {
                            contentWrapper.style.width = sheetWidth + 'px';
                            contentWrapper.style.height = sheetHeight + 'px';
                        }
                    } else {
                        // Back sheet not visible - use default dimensions
                        if (frontPage) {
                            frontPage.classList.add('active');
                        }
                        // Set default position and size
                        sheetContainer.style.position = 'absolute';
                        sheetContainer.style.top = '70px';
                        sheetContainer.style.left = '50%';
                        sheetContainer.style.transform = 'translateX(-50%)';
                        sheetContainer.style.maxWidth = '800px';
                        sheetContainer.style.width = 'calc(100% - 40px)';
                    }

                    sheetContainer.style.display = 'block';
                    bringToFront(sheetContainer);
                    // Update scrollable area to show full sheet
                    setTimeout(() => updateScrollableArea(), 50);
                    // Rescale overlays after showing (important when re-opening from saved closed state)
                    const rescale = () => {
                        if (typeof scaleSheetFields === 'function') {
                            scaleSheetFields();
                        }
                    };
                    rescale();
                    setTimeout(rescale, 50);
                    setTimeout(rescale, 150);
                }
            }

            // Save window state
            if (window.saveWindowState) {
                window.saveWindowState('sheetContainerFront');
            }
        });
    }

    // Toggle back page sheet button
    const toggleSheetBackBtn = document.getElementById('toggleSheetBack');
    if (toggleSheetBackBtn) {
        toggleSheetBackBtn.addEventListener('click', () => {
            const sheetContainer = document.getElementById('sheetContainerBack');
            const isVisible = sheetContainer && sheetContainer.style.display === 'block';
            const isCharacterType = window.currentSheetType === 'character';

            // If character sheet back is visible, hide it
            if (isCharacterType && isVisible) {
                sheetContainer.style.display = 'none';
            } else {
                // Close combat panel if open (sheet-fields needs to be in frontPage)
                var combatPanel2 = document.getElementById('combatPanel');
                if (combatPanel2 && combatPanel2.classList.contains('open')) {
                    if (typeof window.closeCombatPanelFull === 'function') window.closeCombatPanelFull();
                }

                // Otherwise, switch to character type and show back
                if (window.currentSheetType === 'monster') {
                    switchSheetType('character');
                }
                if (sheetContainer) {
                    sheetContainer.style.display = 'block';

                    // Setup back page dimensions and structure (copy logic from flip button)
                    const frontSheet = document.getElementById('sheetContainerFront');
                    const backPage = document.getElementById('backPage');
                    const contentWrapper = sheetContainer.querySelector('.sheet-content-wrapper');

                    // If front sheet is visible, copy its dimensions but offset position
                    if (frontSheet && window.getComputedStyle(frontSheet).display !== 'none') {
                        // Offset back sheet so it doesn't exactly overlap front
                        const frontLeft = parseInt(frontSheet.style.left) || 0;
                        const frontTop = parseInt(frontSheet.style.top) || 0;
                        sheetContainer.style.left = (frontLeft + 40) + 'px';
                        sheetContainer.style.top = (frontTop + 40) + 'px';
                        sheetContainer.style.width = frontSheet.style.width;
                        sheetContainer.style.height = frontSheet.style.height;
                        sheetContainer.style.maxWidth = frontSheet.style.maxWidth;
                        sheetContainer.style.transform = frontSheet.style.transform;
                        sheetContainer.style.position = frontSheet.style.position;

                        const sheetWidth = parseInt(frontSheet.style.width);
                        const sheetHeight = parseInt(frontSheet.style.height);

                        if (backPage && sheetWidth && sheetHeight) {
                            backPage.classList.add('active');
                            backPage.style.width = sheetWidth + 'px';
                            backPage.style.height = sheetHeight + 'px';

                            const img = backPage.querySelector('.sheet-background img');
                            const background = backPage.querySelector('.sheet-background');
                            if (img) {
                                img.style.width = sheetWidth + 'px';
                                img.style.maxWidth = 'none';
                                img.style.minWidth = sheetWidth + 'px';
                                img.style.height = 'auto';
                                img.style.display = 'block';
                            }
                            if (background) {
                                background.style.width = sheetWidth + 'px';
                                background.style.height = sheetHeight + 'px';
                            }
                        }

                        if (contentWrapper && sheetWidth && sheetHeight) {
                            contentWrapper.style.width = sheetWidth + 'px';
                            contentWrapper.style.height = sheetHeight + 'px';
                        }
                    } else {
                        // Front sheet not visible - use default dimensions
                        if (backPage) {
                            backPage.classList.add('active');
                        }
                        // Set default position and size
                        sheetContainer.style.position = 'absolute';
                        sheetContainer.style.top = '70px';
                        sheetContainer.style.left = '50%';
                        sheetContainer.style.transform = 'translateX(-50%)';
                        sheetContainer.style.maxWidth = '800px';
                        sheetContainer.style.width = 'calc(100% - 40px)';
                    }

                    bringToFront(sheetContainer);
                    // Update scrollable area to show full sheet and scale fields
                    setTimeout(() => {
                        updateScrollableArea();
                        if (typeof scaleSheetFields === 'function') {
                            scaleSheetFields();
                        }
                    }, 50);
                }
            }

            // Save window state
            if (window.saveWindowState) {
                window.saveWindowState('sheetContainerBack');
            }
        });
    }

    // Handout system event listeners
    const uploadHandoutBtn = document.getElementById('uploadHandoutBtn');
    if (uploadHandoutBtn) {
        uploadHandoutBtn.addEventListener('click', uploadHandouts);
    }

    const handoutFileInput = document.getElementById('handoutFileInput');
    if (handoutFileInput) {
        handoutFileInput.addEventListener('change', handleHandoutFileSelection);
    }

    // Player handout upload button and file input
    const uploadPlayerHandoutBtn = document.getElementById('uploadPlayerHandoutBtn');
    if (uploadPlayerHandoutBtn) {
        uploadPlayerHandoutBtn.addEventListener('click', uploadPlayerHandouts);
    }

    const playerHandoutFileInput = document.getElementById('playerHandoutFileInput');
    if (playerHandoutFileInput) {
        playerHandoutFileInput.addEventListener('change', handlePlayerHandoutFileSelection);
    }

    // Keeper password section removed - authentication now handled by login system

    // Calculator panel controls
    const toggleCalculatorPanelBtn = document.getElementById('toggleCalculatorPanel');
    if (toggleCalculatorPanelBtn) {
        toggleCalculatorPanelBtn.addEventListener('click', toggleCalculatorPanel);
    }

    const minimizeCalculatorBtn = document.getElementById('minimizeCalculator');
    if (minimizeCalculatorBtn) {
        minimizeCalculatorBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const panel = document.getElementById('calculatorPanel');
            const content = panel.querySelector('.calculator-content');
            const isMinimized = panel.classList.contains('minimized');

            panel.classList.toggle('minimized');

            if (isMinimized) {
                minimizeCalculatorBtn.textContent = '−';
                minimizeCalculatorBtn.title = 'Minimize';
                if (content) content.style.display = '';
            } else {
                minimizeCalculatorBtn.textContent = '□';
                minimizeCalculatorBtn.title = 'Restore';
                if (content) content.style.display = 'none';
            }
        });
    }

    const closeCalculatorBtn = document.getElementById('closeCalculator');
    if (closeCalculatorBtn) {
        closeCalculatorBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const panel = document.getElementById('calculatorPanel');
            if (typeof window.closePanel === 'function' && panel) {
                window.closePanel(panel);
            } else {
                toggleCalculatorPanel();
            }
        });
    }

    // Notepad panel controls
    const toggleNotepadPanelBtn = document.getElementById('toggleNotepadPanel');
    if (toggleNotepadPanelBtn) {
        toggleNotepadPanelBtn.addEventListener('click', () => {
            if (typeof window.toggleNotepadPanel === 'function') {
                window.toggleNotepadPanel();
            }
        });
    }

    // Paint panel controls
    const togglePaintPanelBtn = document.getElementById('togglePaintPanel');
    if (togglePaintPanelBtn) {
        togglePaintPanelBtn.addEventListener('click', () => {
            if (typeof window.togglePaintPanel === 'function') {
                window.togglePaintPanel();
            }
        });
    }

    // Calculator event listeners (expression-based calculator)
    const calculateBtn = document.getElementById('calculateBtn');
    if (calculateBtn) {
        calculateBtn.addEventListener('click', calculateExpression);
    }

    const clearHistoryBtn = document.getElementById('clearHistory');
    if (clearHistoryBtn) {
        clearHistoryBtn.addEventListener('click', clearHistory);
    }

    // Calculator expression textarea - allow Enter to calculate
    const calcExpression = document.getElementById('calcExpression');
    if (calcExpression) {
        calcExpression.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                calculateExpression();
            }
        });
    }

    const confirmHandoutDistributionBtn = document.getElementById('confirmHandoutDistribution');
    if (confirmHandoutDistributionBtn) {
        confirmHandoutDistributionBtn.addEventListener('click', confirmHandoutDistribution);
    }

    const cancelHandoutDistributionBtn = document.getElementById('cancelHandoutDistribution');
    if (cancelHandoutDistributionBtn) {
        cancelHandoutDistributionBtn.addEventListener('click', closeHandoutModal);
    }

    const closeHandoutModalBtn = document.getElementById('closeHandoutModal');
    if (closeHandoutModalBtn) {
        closeHandoutModalBtn.addEventListener('click', closeHandoutModal);
    }

    const distributeToAllCheckbox = document.getElementById('distributeToAll');
    if (distributeToAllCheckbox) {
        distributeToAllCheckbox.addEventListener('change', (e) => {
            const playerCheckboxes = document.querySelectorAll('.handout-player-checkbox');
            playerCheckboxes.forEach(cb => {
                cb.checked = e.target.checked && cb.dataset.online === 'true';
                cb.disabled = e.target.checked;
            });
        });
    }

    // Chat panel toggle button
    const toggleChatBtn = document.getElementById('toggleChat');
    if (toggleChatBtn) {
        toggleChatBtn.addEventListener('click', toggleChat);
    }

    // Close chat button
    const closeChatBtn = document.getElementById('closeChat');
    if (closeChatBtn) {
        closeChatBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation(); // Stop all other handlers

            const panel = document.getElementById('chatPanel');
            if (typeof window.closePanel === 'function' && panel) {
                window.closePanel(panel);
            } else if (panel) {
                panel.classList.remove('open');
                panel.classList.remove('minimized');

                // Reset minimize button
                const minimizeBtn = panel.querySelector('.btn-minimize');
                if (minimizeBtn) {
                    minimizeBtn.textContent = '-';
                    minimizeBtn.title = 'Minimize';
                }

                // Save window state
                if (typeof window.saveWindowState === 'function') {
                    window.saveWindowState('chatPanel');
                }
            }
        }, true); // Use capture phase
    }

    // Send chat button
    const sendChatBtn = document.getElementById('sendChat');
    if (sendChatBtn) {
        sendChatBtn.addEventListener('click', sendChatMessage);
    }
    setupChatAttachmentControls();
    renderChatAttachmentQueue();

    setupChatE2eeControls();

    // Allow Enter key to send chat message
    const chatInput = document.getElementById('chatMessage');
    if (chatInput) {
        chatInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                sendChatMessage();
            }
        });
    }

    // Toggle emoticon picker
    const toggleEmoticonsBtn = document.getElementById('toggleEmoticons');
    const emoticonPicker = document.getElementById('emoticonPicker');
    rebuildChatEmoticonButtons();
    if (toggleEmoticonsBtn && emoticonPicker) {
        toggleEmoticonsBtn.addEventListener('click', () => {
            const isVisible = emoticonPicker.style.display !== 'none';
            emoticonPicker.style.display = isVisible ? 'none' : 'block';
        });
    }

    // Emoticon button clicks (event delegation for rebuilt grid)
    if (emoticonPicker) {
        emoticonPicker.addEventListener('click', (e) => {
            const btn = e.target.closest('.emoticon-btn');
            if (!btn) return;
            const emoticon = btn.getAttribute('data-emoticon');
            if (chatInput && emoticon) {
                // Insert emoticon at cursor position or append to end
                const cursorPos = chatInput.selectionStart;
                const textBefore = chatInput.value.substring(0, cursorPos);
                const textAfter = chatInput.value.substring(chatInput.selectionEnd);
                chatInput.value = textBefore + emoticon + textAfter;

                // Move cursor after the emoticon
                const newCursorPos = cursorPos + emoticon.length;
                chatInput.setSelectionRange(newCursorPos, newCursorPos);
                chatInput.focus();

                // Hide emoticon picker after selection
                emoticonPicker.style.display = 'none';
            }
        });
    }

    // Close emoticon picker when clicking outside
    document.addEventListener('click', (e) => {
        if (emoticonPicker && toggleEmoticonsBtn) {
            const isClickInsidePicker = emoticonPicker.contains(e.target);
            const isClickOnToggle = toggleEmoticonsBtn.contains(e.target);

            if (!isClickInsidePicker && !isClickOnToggle && emoticonPicker.style.display === 'block') {
                emoticonPicker.style.display = 'none';
            }
        }
    });

    // Refresh users button (WHO command)
    const refreshUsersBtn = document.getElementById('refreshUsers');
    if (refreshUsersBtn) {
        refreshUsersBtn.addEventListener('click', fetchOnlineUsers);
    }

    // Close users list button
    const closeUsersBtn = document.getElementById('closeUsersList');
    if (closeUsersBtn) {
        closeUsersBtn.addEventListener('click', () => {
            document.getElementById('onlineUsersList').style.display = 'none';
        });
    }

    // === CLICK-TO-ROLL ON SKILL FIELDS ===
    addClickToRollOnSkills();
    addClickToRollOnWeapons();
    addDerivedStatRolls();
    addCharacteristicRolls();
    addMonsterSheetRolls();

    // === CHARACTER MANAGEMENT ===
    // Initialize character system - AWAIT to ensure dynamic sheets load before continuing
    await initializeCharacterSystem();

    // Refresh all skill tooltips after character system initialization
    // This ensures tooltips reflect loaded data
    setTimeout(() => {
        if (typeof window.refreshAllSkillTooltips === 'function') {
            window.refreshAllSkillTooltips();
        }
    }, 200);

    // Character select dropdown
    const characterSelect = document.getElementById('characterSelect');
    if (characterSelect) {
        characterSelect.addEventListener('change', handleCharacterSelectChange);
    }

    // New character button
    const newCharacterBtn = document.getElementById('newCharacterBtn');
    if (newCharacterBtn) {
        newCharacterBtn.addEventListener('click', createNewCharacter);
    }

    // Delete character button
    const deleteCharacterBtn = document.getElementById('deleteCharacterBtn');
    if (deleteCharacterBtn) {
        deleteCharacterBtn.addEventListener('click', deleteCurrentCharacter);
    }
});

// Track notification positions
let notificationStack = [];
const NOTIFICATION_SPACING = 10; // Gap between notifications
const NOTIFICATION_START_TOP = 80;

// Show inline notification for skill roll result
function showSkillRollNotification(skillName, result, fieldElement, skillCheckbox) {
    const parsed = parseServerResponse(result.serverResponse);

    // Extract skill value from expression (format: "SkillName"Value)
    let skillValue = '?';
    if (result.expression) {
        const expressionMatch = result.expression.match(/"[^"]+"\s*(\d+)/);
        if (expressionMatch) {
            skillValue = expressionMatch[1];
        }
    }

    let message = '';
    let emoji = '';
    let bgColor = '#4CAF50';
    let textColor = 'white';
    let isSuccess = false;
    let isCritSuccess = false;
    let isCritFail = false;

    if (parsed && parsed.result) {
        const roll = parsed.diceRolls.split('|')[0].split(':')[1] || '?';
        const rawResultText = parsed.result;
        const resultText = String(rawResultText || '')
            .replace(/Impail!/gi, '')
            .replace(/Fummel!/gi, '')
            .trim() || rawResultText;
        const isTechnicalError = isRollTechnicalError(resultText);

        // Parse result - check for negative numbers or specific keywords
        const resultNumber = parseFloat(resultText);
        const isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;
        const houseRulesForCrit = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        const enableCritFumble = houseRulesForCrit.enableCritFumble === true;
        let actualRoll = parseInt(roll, 10);
        if (roll === '00' || roll === '0') {
            actualRoll = 100;
        }
        const skillTarget = parseInt(skillValue, 10);
        const localCritical = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(skillTarget) &&
            skillTarget > 0 &&
            actualRoll <= (skillTarget / 10) &&
            !isNegativeResult;
        const localFumble = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(skillTarget) &&
            skillTarget > 0 &&
            (actualRoll === 100 ||
                (actualRoll === 96 && skillTarget <= 15) ||
                (actualRoll === 97 && skillTarget <= 35) ||
                (actualRoll === 98 && skillTarget <= 55) ||
                (actualRoll === 99 && skillTarget <= 75));
        const localAlwaysFail = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(skillTarget) &&
            skillTarget > 75 &&
            actualRoll === 99;
        const hasCriticalResult = enableCritFumble && (/Impail!/i.test(rawResultText || '') || localCritical);
        const hasFumbleResult = enableCritFumble && (/Fummel!/i.test(rawResultText || '') || localFumble);

        // Determine emoji based on result (check for exact spelling "Impail!" and "Fummel!")
        let displayResult = resultText;
        if (isTechnicalError) {
            emoji = "⚠️";
            bgColor = "#ff9800";
            textColor = "black";
            displayResult = resultText || "Syntax error";
            isSuccess = false;
        } else if (hasCriticalResult) {
            emoji = '????'; // Critical success
            bgColor = '#FFD700'; // Gold
            textColor = 'black';
            isSuccess = true;
            isCritSuccess = true;
            displayResult = `${resultText} CRIT`.trim();
        } else if (hasFumbleResult) {
            emoji = '????'; // Critical failure
            bgColor = '#000000'; // Black
            isCritFail = true;
            displayResult = `${resultText} FUMBLE`.trim();
        } else if (localAlwaysFail || isNegativeResult || resultText.toLowerCase().includes('fail') || resultText.toLowerCase().includes('miss')) {
            emoji = '?'; // Regular failure
            bgColor = '#f44336';
            if (localAlwaysFail && !/fail|miss|uansett/i.test(displayResult)) {
                displayResult = `${displayResult} FAILED ANYWAY`.trim();
            }
        } else {
            emoji = '?'; // Success
            bgColor = '#4CAF50';
            isSuccess = true;
        }

        // Format message with skill name and value: "Magic"70: Rolled 35, Result: 15
        message = `${emoji} "${skillName}"${skillValue}: ${roll}  ${displayResult}`;

        // Auto-check skill checkbox on success (if house rule is enabled) - read from localStorage for reliable remote updates
        const autoCheckXPSettings = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        const autoCheckXP = autoCheckXPSettings.autoCheckXP === true;
        if (!isTechnicalError && autoCheckXP && (isSuccess || isCritSuccess) && skillCheckbox && !skillCheckbox.checked) {
            skillCheckbox.checked = true;
            autoSave();
            // Sync to linked weapons/skills in 1990s system
            if (!is7eSystem() && skillCheckbox.id) {
                // Check if this is a weapon checkbox or skill checkbox
                const weaponMatch = skillCheckbox.id.match(/^check_weapon(\d+)$/);
                if (weaponMatch) {
                    // This is a weapon checkbox - sync to skill and cascade to other weapons
                    syncWeaponCheckToSkill1990s(parseInt(weaponMatch[1]));
                } else {
                    // This is a skill checkbox - sync to all linked weapons
                    syncSkillCheckToWeapons1990s(skillCheckbox.id);
                }
            }
        }
    } else if (result.error) {
        emoji = '⚠️';
        message = `${emoji} "${skillName}"${skillValue}: Error - ${result.error}`;
        bgColor = '#f44336';
    } else {
        emoji = '🎲';
        message = `${emoji} "${skillName}"${skillValue}: Roll sent to server`;
        bgColor = '#2196F3';
    }

    // Skip pending/timeout messages entirely - the actual result will come via polling and show as popup
    const isPendingMessage = result.isPending ||
        message.includes('Roll sent to server') ||
        message.includes('Roll sent:') ||
        (result.serverResponse && (
            result.serverResponse.includes('Result fetch timed out') ||
            result.serverResponse.includes('Result will appear shortly')
        ));

    if (isPendingMessage) {
        return; // Don't show popup for pending messages - wait for actual result
    }

    // Calculate position based on existing notifications
    let topPosition = NOTIFICATION_START_TOP;
    notificationStack.forEach(notif => {
        if (notif && document.body.contains(notif)) {
            topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
        }
    });

    // Create notification element
    const notification = document.createElement('div');
    notification.className = 'skill-roll-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${bgColor};
        color: ${textColor};
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 10000;
        font-size: 14px;
        font-weight: 500;
        max-width: 400px;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
    `;
    notification.textContent = message;

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Function to reposition all notifications
    function repositionNotifications() {
        let currentTop = NOTIFICATION_START_TOP;
        notificationStack = notificationStack.filter(notif => document.body.contains(notif));
        notificationStack.forEach(notif => {
            notif.style.top = `${currentTop}px`;
            currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
        });
    }

    // Remove after 8 seconds (doubled from 4)
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            if (document.body.contains(notification)) {
                document.body.removeChild(notification);
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }
        }, 300);
    }, 8000);

    // Also add to dice roller log for reference
    const html = formatDiceResult(result);

    // Extract timestamp from server response if available
    let timestamp = null;
    if (result.serverResponse && !result.isLocal) {
        const parsed = parseServerResponse(result.serverResponse);
        if (parsed && parsed.timestamp) {
            timestamp = parsed.timestamp;
        }
    }

    addDiceResult(html, timestamp);
}

// Roll for experience points
async function rollForExperience(field, skillName, fieldValue, skillCheckbox) {
    // Parse current skill value (support math expressions)
    let currentSkillValue;
    const hasMath = /[+\-*/]/.test(fieldValue);

    if (hasMath) {
        try {
            currentSkillValue = eval(fieldValue);
        } catch (e) {
            alert('Invalid skill value expression');
            return;
        }
    } else {
        currentSkillValue = parseInt(fieldValue);
        if (isNaN(currentSkillValue)) {
            currentSkillValue = 0;
        }
    }

    // If skill value is 0 or negative, try to get base chance
    let baseChance = 0;
    if (currentSkillValue <= 0) {
        baseChance = getSkillBaseValue(skillName) || 0;
    }

    // Determine the value to use for the roll
    const rollValue = currentSkillValue > 0 ? currentSkillValue : baseChance;

    // If both skill and base are 0 - automatic fail, directly roll 1d6 for improvement
    if (rollValue === 0) {

        // Track for 1d6 handling
        window.pendingXPRolls[skillName + '_1d6'] = {
            field: field,
            currentValue: 0,
            baseValue: 0,
            isFumble: false,
            isAutoFail: true,
            timestamp: Date.now()
        };

        // Send 1d6 roll to server
        const expDiceExpression = `"${skillName} XP"1d6`;
        await rollDiceOnServer(expDiceExpression);

        showExperienceNotification(
            `📚 ${skillName} Experience!\n\nSkill is 0% (no base chance).\nAutomatic fail - rolling 1d6 for improvement...`,
            '#9C27B0',
            'white'
        );
        return;
    }

    // Track this XP roll so we can handle the result when it comes back
    window.pendingXPRolls[skillName] = {
        field: field,
        currentValue: currentSkillValue,
        baseValue: baseChance,
        rollValue: rollValue,
        timestamp: Date.now()
    };

    // Send experience check to server marked with "XP" to prevent auto-checking
    // The result will come back via polling and show as a popup
    const xpExpression = `"${skillName} XP"${rollValue}`;
    await rollDiceOnServer(xpExpression);

    // Show pending message
    const valueDesc = currentSkillValue > 0
        ? `Current skill: ${currentSkillValue}%`
        : `Using base chance: ${baseChance}%`;

    showExperienceNotification(
        `📚 ${skillName} Experience Check\n\n${valueDesc}\nRoll sent to server...\n\nIf you fail/fumble, 1d6 will be auto-rolled and added to skill.`,
        '#2196F3',
        'white'
    );
}

// Handle XP failure - auto-roll 1d6 and add to skill
async function handleXPFailure(skillName, pendingXP, isFumble) {
    const field = pendingXP.field;
    const currentValue = pendingXP.currentValue || 0;
    const baseValue = pendingXP.baseValue || 0;
    const rollValue = pendingXP.rollValue || currentValue || baseValue;

    // Send 1d6 roll to server marked with XP
    const expDiceExpression = `"${skillName} XP"1d6`;
    const result = await rollDiceOnServer(expDiceExpression);

    // Show notification that 1d6 is being rolled
    const emoji = isFumble ? '💀📚' : '❌📚';
    const bgColor = isFumble ? '#000000' : '#f44336';

    showExperienceNotification(
        `${emoji} ${skillName} Experience!\n\n${isFumble ? 'Fumbled!' : 'Failed!'} the check.\n\nRolling 1d6 for experience gain...`,
        bgColor
    );

    // The 1d6 result will come back via polling
    // We'll handle it when it arrives and update the skill value
    // Track this 1d6 roll with all necessary values
    window.pendingXPRolls[skillName + '_1d6'] = {
        field: field,
        currentValue: currentValue,
        baseValue: baseValue,
        rollValue: rollValue,
        isFumble: isFumble,
        timestamp: Date.now()
    };
}

// Show experience gain notification
function showExperienceNotification(message, bgColor, textColor = 'white', duration = 10000) {
    // Calculate position based on existing notifications
    let topPosition = NOTIFICATION_START_TOP;
    notificationStack.forEach(notif => {
        if (notif && document.body.contains(notif)) {
            topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
        }
    });

    const notification = document.createElement('div');
    notification.className = 'skill-roll-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${bgColor};
        color: ${textColor};
        padding: 20px 28px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.4);
        z-index: 200001;
        font-size: 15px;
        font-weight: 600;
        max-width: 450px;
        white-space: pre-line;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
        border: 2px solid rgba(255,255,255,0.3);
    `;
    notification.textContent = message;

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Function to reposition all notifications
    function repositionNotifications() {
        let currentTop = NOTIFICATION_START_TOP;
        notificationStack = notificationStack.filter(notif => document.body.contains(notif));
        notificationStack.forEach(notif => {
            notif.style.top = `${currentTop}px`;
            currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
        });
    }

    // Remove after specified duration (default 10 seconds for experience notifications)
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            if (document.body.contains(notification)) {
                document.body.removeChild(notification);
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }
        }, 300);
    }, duration);
}

// Show roll detected cursor feedback - visual indicator that double-click was registered
// Changes cursor to 'progress' for 1 second to confirm the roll action was detected
function showRollDetectedCursor(duration = 1000) {
    document.body.classList.add('roll-in-progress');
    setTimeout(() => {
        document.body.classList.remove('roll-in-progress');
    }, duration);
}

// Export to window for use by all modules
window.showRollDetectedCursor = showRollDetectedCursor;

// Show weapon attack notification
function showWeaponAttackNotification(weaponName, attackValue, roll, isImpale, isSuccess, weaponCheckbox) {
    let message = '';
    let emoji = '';
    let bgColor = '#4CAF50';
    let textColor = 'white';

    if (isImpale) {
        emoji = '🎯💥'; // Impale!
        bgColor = '#FFD700'; // Gold
        textColor = 'black';
        message = `${emoji} ${weaponName}: Rolled ${roll} vs ${attackValue} - Impale!`;
    } else if (isSuccess) {
        emoji = '✅'; // Success
        bgColor = '#4CAF50';
        message = `${emoji} ${weaponName}: Rolled ${roll} vs ${attackValue} - Hit!`;
    } else {
        emoji = '❌'; // Miss
        bgColor = '#f44336';
        message = `${emoji} ${weaponName}: Rolled ${roll} vs ${attackValue} - Miss`;
    }

    // Auto-check weapon checkbox on success
    if ((isSuccess || isImpale) && weaponCheckbox && !weaponCheckbox.checked) {
        weaponCheckbox.checked = true;
        autoSave();
    }

    // Calculate position based on existing notifications
    let topPosition = NOTIFICATION_START_TOP;
    notificationStack.forEach(notif => {
        if (notif && document.body.contains(notif)) {
            topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
        }
    });

    // Create notification element
    const notification = document.createElement('div');
    notification.className = 'skill-roll-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${bgColor};
        color: ${textColor};
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 10000;
        font-size: 14px;
        font-weight: 500;
        max-width: 400px;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
    `;
    notification.textContent = message;

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Function to reposition all notifications
    function repositionNotifications() {
        let currentTop = NOTIFICATION_START_TOP;
        notificationStack = notificationStack.filter(notif => document.body.contains(notif));
        notificationStack.forEach(notif => {
            notif.style.top = `${currentTop}px`;
            currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
        });
    }

    // Remove after 8 seconds
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            if (document.body.contains(notification)) {
                document.body.removeChild(notification);
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }
        }, 300);
    }, 8000);
}

// Helper function to get readable skill name from skill key
function getReadableSkillName(skillKey) {
    const skillNameMap = {
        'accounting': 'Accounting',
        'anthropology': 'Anthropology',
        'appraise': 'Appraise',
        'archaeology': 'Archaeology',
        'artCraft': 'Art/Craft',
        'artCraft_type': 'Art/Craft',
        'astronomy': 'Astronomy',
        'axe': 'Axe',
        'bargain': 'Bargain',
        'blackjack': 'Blackjack',
        'botany': 'Botany',
        'camouflage': 'Camouflage',
        'charm': 'Charm',
        'chemistry': 'Chemistry',
        'climb': 'Climb',
        'club': 'Club',
        'computer': 'Computer Use',
        'computerUse': 'Computer Use',
        'conceal': 'Conceal',
        'creditRating': 'Credit Rating',
        'cthulhuMythos': 'Cthulhu Mythos',
        'debate': 'Debate',
        'demolitions': 'Demolitions',
        'diagnoseDisease': 'Diagnose Disease',
        'disguise': 'Disguise',
        'dodge': 'Dodge',
        'drive': 'Drive',
        'driveAuto': 'Drive Auto',
        'driveCarriage': 'Drive Carriage',
        'electricalRepair': 'Electrical Repair',
        'electronics': 'Electronics',
        'fastTalk': 'Fast Talk',
        'fighting': 'Fighting',
        'fighting_dup': 'Fighting',
        'firearms': 'Firearms',
        'firstAid': 'First Aid',
        'fist': 'Fist/Punch',
        'flamethrower': 'Flamethrower',
        'geology': 'Geology',
        'grapple': 'Grapple',
        'handgun': 'Handgun',
        'headbutt': 'Head Butt',
        'heavyWeapons': 'Heavy Weapons',
        'hide': 'Hide',
        'history': 'History',
        'intimidate': 'Intimidate',
        'jump': 'Jump',
        'kick': 'Kick',
        'knife': 'Knife',
        'languageOther': 'Other Language',
        'languageOwn': 'Own Language',
        'launchWeapons': 'Launch Weapons',
        'law': 'Law',
        'libraryUse': 'Library Use',
        'linguist': 'Linguist',
        'listen': 'Listen',
        'locksmith': 'Locksmith',
        'machineGun': 'Machine Gun',
        'makeMaps': 'Make Maps',
        'martialArts': 'Martial Arts',
        'mechanicalRepair': 'Mechanical Repair',
        'medicine': 'Medicine',
        'melee': 'Melee',
        'naturalHistory': 'Natural History',
        'naturalWorld': 'Natural World',
        'navigate': 'Navigate',
        'occult': 'Occult',
        'operateHeavyMachine': 'Operate Heavy Machine',
        'oratory': 'Oratory',
        'otherLanguage': 'Other Language',
        'ownLanguage': 'Own Language',
        'persuade': 'Persuade',
        'pharmacy': 'Pharmacy',
        'photography': 'Photography',
        'physics': 'Physics',
        'pickPocket': 'Pick Pocket',
        'pilot': 'Pilot',
        'pilotAircraft': 'Pilot Aircraft',
        'pilotBalloon': 'Pilot Balloon',
        'pilotBoat': 'Pilot Boat',
        'psychoanalysis': 'Psychoanalysis',
        'psychology': 'Psychology',
        'readWriteEng': 'Read/Write English',
        'ride': 'Ride',
        'rifle': 'Rifle',
        'sabre': 'Sabre',
        'science': 'Science',
        'shotgun': 'Shotgun',
        'sing': 'Sing',
        'smg': 'Submachine Gun',
        'sneak': 'Sneak',
        'spotHidden': 'Spot Hidden',
        'survival': 'Survival',
        'swim': 'Swim',
        'sword': 'Sword',
        'throw': 'Throw',
        'track': 'Track',
        'treatDisease': 'Treat Disease',
        'treatPoison': 'Treat Poison',
        'zoology': 'Zoology',
        'art': 'Art',
        'craft': 'Craft'
    };

    // Check direct mapping first
    if (skillNameMap[skillKey]) {
        return skillNameMap[skillKey];
    }

    // Handle _half and _fifth suffixes
    const baseKey = skillKey.replace(/_(half|fifth)$/, '');
    if (skillNameMap[baseKey]) {
        const suffix = skillKey.endsWith('_half') ? ' (Hard)' : skillKey.endsWith('_fifth') ? ' (Extreme)' : '';
        return skillNameMap[baseKey] + suffix;
    }

    // Fallback: convert camelCase to readable format
    if (skillKey) {
        return skillKey
            .replace(/([A-Z])/g, ' $1')
            .replace(/^./, str => str.toUpperCase())
            .trim();
    }

    return null;
}

// Add double-click-to-roll functionality on skill fields
function addClickToRollOnSkills() {
    // Find all skill fields (they follow a pattern)
    // Include both skill_ fields and check_ text fields (for custom0)
    const skillFields = document.querySelectorAll('input[id*="skill_"], input[id*="check_"][type="text"]');

    skillFields.forEach(field => {
        // Avoid double-binding if this function is called again (e.g., after dynamic field injection)
        if (field.dataset && field.dataset.clickToRollAttached === '1') {
            return;
        }
        if (field.dataset) field.dataset.clickToRollAttached = '1';

        // Skip if this is a weapon or stat field, not a skill
        if (field.id.includes('weapon') || field.id.match(/^(str|con|siz|int|pow|dex|app|edu|san|hp|mp|luck|idea|know|damageBonus)$/)) {
            return;
        }

        // Get skill name for the tooltip
        const skillKey = field.id.replace('skill_', '').replace('check_', '').replace('_value', '');
        let readableSkillName = getReadableSkillName(skillKey);

        // Special handling for Pilot and Drive with specializations
        if (field.id.includes('pilot')) {
            const pilotTypeField = document.getElementById('skill_pilot_type');
            const pilotType = pilotTypeField?.value?.trim();
            if (pilotType) {
                readableSkillName = `Pilot (${pilotType})`;
            } else {
                readableSkillName = 'Pilot';
            }
        } else if (field.id.includes('drive')) {
            const driveTypeField = document.getElementById('skill_drive_type');
            const driveType = driveTypeField?.value?.trim();
            if (driveType) {
                readableSkillName = `Drive (${driveType})`;
            } else {
                readableSkillName = 'Drive';
            }
        }
        // Special handling for Read/Write 1-3 with language specializations
        else if (field.id.includes('readWrite1')) {
            const typeField = document.getElementById('skill_readWrite1_type');
            const language = typeField?.value?.trim();
            readableSkillName = language ? `Read/Write (${language})` : 'Read/Write';
        } else if (field.id.includes('readWrite2')) {
            const typeField = document.getElementById('skill_readWrite2_type');
            const language = typeField?.value?.trim();
            readableSkillName = language ? `Read/Write (${language})` : 'Read/Write';
        } else if (field.id.includes('readWrite3')) {
            const typeField = document.getElementById('skill_readWrite3_type');
            const language = typeField?.value?.trim();
            readableSkillName = language ? `Read/Write (${language})` : 'Read/Write';
        }
        // Special handling for Speak 1-2 with language specializations
        else if (field.id.includes('speak1')) {
            const typeField = document.getElementById('skill_speak1_type');
            const language = typeField?.value?.trim();
            readableSkillName = language ? `Speak (${language})` : 'Speak';
        } else if (field.id.includes('speak2')) {
            const typeField = document.getElementById('skill_speak2_type');
            const language = typeField?.value?.trim();
            readableSkillName = language ? `Speak (${language})` : 'Speak';
        }

        // Add visual indicator with skill name
        field.title = readableSkillName ?
            `${readableSkillName} - Double-click to roll` :
            'Double-click to roll this skill';

        // Store function to update this field's tooltip (for dynamic updates)
        if (field.id.includes('pilot')) {
            if (!window._pilotTooltipFields) window._pilotTooltipFields = [];
            window._pilotTooltipFields.push(field);
        } else if (field.id.includes('drive')) {
            if (!window._driveTooltipFields) window._driveTooltipFields = [];
            window._driveTooltipFields.push(field);
        } else if (field.id.includes('readWrite1')) {
            if (!window._readWrite1TooltipFields) window._readWrite1TooltipFields = [];
            window._readWrite1TooltipFields.push(field);
        } else if (field.id.includes('readWrite2')) {
            if (!window._readWrite2TooltipFields) window._readWrite2TooltipFields = [];
            window._readWrite2TooltipFields.push(field);
        } else if (field.id.includes('readWrite3')) {
            if (!window._readWrite3TooltipFields) window._readWrite3TooltipFields = [];
            window._readWrite3TooltipFields.push(field);
        } else if (field.id.includes('speak1')) {
            if (!window._speak1TooltipFields) window._speak1TooltipFields = [];
            window._speak1TooltipFields.push(field);
        } else if (field.id.includes('speak2')) {
            if (!window._speak2TooltipFields) window._speak2TooltipFields = [];
            window._speak2TooltipFields.push(field);
        }
        // Custom skills (custom0-6)
        else {
            const customMatch = field.id.match(/custom(\d+)/);
            if (customMatch) {
                const num = customMatch[1];
                if (!window._customTooltipFields) window._customTooltipFields = {};
                if (!window._customTooltipFields[num]) window._customTooltipFields[num] = [];
                window._customTooltipFields[num].push(field);
            }
        }

        // Use double-click event
        field.addEventListener('dblclick', async (e) => {
            e.preventDefault();

            // Show cursor feedback to indicate roll was detected
            showRollDetectedCursor();

            // Try to get skill name from nearby elements or ID
            const skillId = field.id;

            // In 7e, the global `auto-xp-check.js` also binds dblclick handlers to all `_half`/`_fifth`
            // fields (including stats). Avoid sending duplicate rolls when that module is active.
            const is7eSystem = document.body.classList.contains('system-coc-7e') || document.body.classList.contains('system-coc-7e-1920') || document.body.classList.contains('system-coc-7e-modern');
            if (is7eSystem && (skillId.endsWith('_half') || skillId.endsWith('_fifth')) && window._autoXPHookInstalled) {
                return;
            }
            let skillName;
            let skillLookupName; // Separate name for base chance lookup (when display name differs)
            let actualSkillField = field; // The field containing the percentage value
            let checkboxId;

            // If double-clicking a Half/Fifth field, roll using base skill /2 or /5
            if (skillId.endsWith('_half') || skillId.endsWith('_fifth')) {
                const baseSkillId = skillId.replace(/_(half|fifth)$/, '');
                const baseField = document.getElementById(baseSkillId);
                let baseLabel = baseSkillId.replace('skill_', '').replace(/_/g, ' ');
                baseLabel = baseLabel.charAt(0).toUpperCase() + baseLabel.slice(1);

                // Fighting rolls should be labeled as "Brawling" (incl. duplicates)
                const isBrawling = baseSkillId === 'skill_fighting' || baseSkillId === 'skill_fighting_dup';
                if (isBrawling) baseLabel = 'Brawling';

                const is7eRollLabel = is7eSystem || (window.ruleset && typeof window.ruleset.getCode === 'function' && window.ruleset.getCode().startsWith('coc-7e'));
                const baseChance = getSkillBaseValue(baseLabel) || 0;
                const divisor = skillId.endsWith('_half') ? 2 : 5;

                const raw = baseField?.value?.trim() || '';
                let baseVal;
                if (!raw || raw === '' || raw === '0') {
                    baseVal = baseChance;
                } else if (/[+*/-]/.test(raw)) {
                    try {
                        baseVal = Math.round(eval(raw));
                    } catch (err) {
                        alert('Invalid skill value expression');
                        return;
                    }
                } else {
                    baseVal = parseInt(raw, 10);
                    if (Number.isNaN(baseVal)) {
                        baseVal = baseChance;
                    }
                }
                const targetVal = Math.floor((Number.isFinite(baseVal) ? baseVal : 0) / divisor);
                const label = is7eRollLabel
                    ? `${baseLabel}${divisor === 2 ? ' (Hard)' : ' (Extreme)'}`
                    : `${baseLabel}/${divisor}`;
                const rollResult = await rollSkillCheckOnServer(label, targetVal);
                const log = document.getElementById('diceResultsLog');
                if (log) {
                    const entry = document.createElement('div');
                    entry.className = 'dice-result-entry skill-roll';
                    entry.innerHTML = formatSkillResult(rollResult);

                    // Add tooltip
                    const now = new Date();
                    const playerName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'Unknown';
                    entry.title = `Rolled: ${now.toLocaleDateString()} ${now.toLocaleTimeString()} | Character: ${playerName}`;

                    log.insertBefore(entry, log.firstChild);
                }
                field.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    field.style.background = '';
                }, 300);
                return;
            }

            // Special handling for custom skills and type-based skills
            if (skillId.match(/skill_custom\d+_name/)) {
                // Double-clicked on custom skill NAME field - get percentage from skill_customN or check_customN field
                const match = skillId.match(/skill_custom(\d+)_name/);
                const num = match[1];
                const nameField = field; // This IS the name field
                // For custom0, percentage field is check_custom0; for custom1-6, it's skill_custom1-6
                actualSkillField = document.getElementById(`skill_custom${num}`) || document.getElementById(`check_custom${num}`);
                skillName = nameField.value?.trim() || 'Custom Skill';
                checkboxId = `check_custom${num}`;
            } else if (skillId.match(/skill_custom\d+$/)) {
                // Double-clicked on custom skill PERCENTAGE field (skill_custom1-6)
                const match = skillId.match(/skill_custom(\d+)/);
                const num = match[1];
                const nameField = document.getElementById(`skill_custom${num}_name`);
                skillName = nameField?.value?.trim() || 'Custom Skill';
                actualSkillField = field; // This IS the percentage field
                checkboxId = `check_custom${num}`;
            } else if (skillId.match(/check_custom\d+/) && field.type === 'text') {
                // Double-clicked on custom skill PERCENTAGE field for custom0 (misnamed as check_custom0)
                const match = skillId.match(/check_custom(\d+)/);
                const num = match[1];
                const nameField = document.getElementById(`skill_custom${num}_name`);
                skillName = nameField?.value?.trim() || 'Custom Skill';
                actualSkillField = field; // This IS the percentage field
                checkboxId = `check_custom${num}`;
            } else if (skillId === 'skill_drive_type') {
                const typeField = field; // This IS the type field
                const driveType = typeField?.value?.trim() || 'vehicle';
                skillName = `Drive (${driveType})`;
                skillLookupName = 'drive'; // For base chance lookup
                actualSkillField = document.getElementById('skill_drive'); // Get percentage field
                checkboxId = 'check_drive';
            } else if (skillId === 'skill_drive') {
                // Double-clicked on Drive percentage field - get type
                const typeField = document.getElementById('skill_drive_type');
                const driveType = typeField?.value?.trim() || 'vehicle';
                skillName = `Drive (${driveType})`;
                skillLookupName = 'drive'; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_drive';
            } else if (skillId === 'skill_driveAuto') {
                // Drive Auto skill (5e-1920s) - no specialization field
                skillName = 'Drive Auto';
                skillLookupName = 'Drive Auto'; // For base chance lookup (20%)
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_driveAuto';
            } else if (skillId === 'skill_driveCarriage') {
                // Drive Carriage skill (5e-1890s) - no specialization field
                skillName = 'Drive Carriage';
                skillLookupName = 'Drive Carriage'; // For base chance lookup (20%)
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_driveCarriage';
            } else if (skillId === 'skill_pilot_type') {
                const typeField = field; // This IS the type field
                const pilotType = typeField?.value?.trim() || 'aircraft';
                skillName = `Pilot (${pilotType})`;
                skillLookupName = 'pilot'; // For base chance lookup
                actualSkillField = document.getElementById('skill_pilot'); // Get percentage field
                checkboxId = 'check_pilot';
            } else if (skillId === 'skill_pilot') {
                // Double-clicked on Pilot percentage field - get type
                const typeField = document.getElementById('skill_pilot_type');
                const pilotType = typeField?.value?.trim() || 'aircraft';
                skillName = `Pilot (${pilotType})`;
                skillLookupName = 'pilot'; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_pilot';
            } else if (skillId.match(/skill_readWrite\d+_type/)) {
                const match = skillId.match(/skill_readWrite(\d+)_type/);
                const num = match[1];
                const typeField = field; // This IS the type field
                const language = typeField?.value?.trim() || 'language';
                skillName = `Read/Write (${language})`;
                skillLookupName = `readWrite${num}`; // For base chance lookup
                actualSkillField = document.getElementById(`skill_readWrite${num}`); // Get percentage field
                checkboxId = `check_readWrite${num}`;
            } else if (skillId.match(/skill_readWrite\d+$/)) {
                // Double-clicked on Read/Write percentage field - get type
                const match = skillId.match(/skill_readWrite(\d+)/);
                const num = match[1];
                const typeField = document.getElementById(`skill_readWrite${num}_type`);
                const language = typeField?.value?.trim() || 'language';
                skillName = `Read/Write (${language})`;
                skillLookupName = `readWrite${num}`; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = `check_readWrite${num}`;
            } else if (skillId.match(/skill_speak\d+_type/)) {
                const match = skillId.match(/skill_speak(\d+)_type/);
                const num = match[1];
                const typeField = field; // This IS the type field
                const language = typeField?.value?.trim() || 'language';
                skillName = `Speak (${language})`;
                skillLookupName = `speak${num}`; // For base chance lookup
                actualSkillField = document.getElementById(`skill_speak${num}`); // Get percentage field
                checkboxId = `check_speak${num}`;
            } else if (skillId.match(/skill_speak\d+$/)) {
                // Double-clicked on Speak percentage field - get type
                const match = skillId.match(/skill_speak(\d+)/);
                const num = match[1];
                const typeField = document.getElementById(`skill_speak${num}_type`);
                const language = typeField?.value?.trim() || 'language';
                skillName = `Speak (${language})`;
                skillLookupName = `speak${num}`; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = `check_speak${num}`;
            } else if (skillId === 'skill_languageOther_type') {
                // Double-clicked on Language (Other) TYPE field
                const typeField = field; // This IS the type field
                const language = typeField?.value?.trim() || 'other';
                skillName = `Language (Other: ${language})`;
                skillLookupName = 'Language Other'; // For base chance lookup
                actualSkillField = document.getElementById('skill_languageOther'); // Get percentage field
                checkboxId = 'check_languageOther';
            } else if (skillId === 'skill_languageOther') {
                // Double-clicked on Language (Other) percentage field - get type
                const typeField = document.getElementById('skill_languageOther_type');
                const language = typeField?.value?.trim() || 'other';
                skillName = `Language (Other: ${language})`;
                skillLookupName = 'Language Other'; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_languageOther';
            } else if (skillId === 'skill_languageOwn_type') {
                // Double-clicked on Language (Own) TYPE field
                const typeField = field; // This IS the type field
                const language = typeField?.value?.trim() || 'own';
                skillName = `Language (Own: ${language})`;
                skillLookupName = 'Language Own'; // For base chance lookup
                actualSkillField = document.getElementById('skill_languageOwn'); // Get percentage field
                checkboxId = 'check_languageOwn';
            } else if (skillId === 'skill_languageOwn') {
                // Double-clicked on Language (Own) percentage field - get type
                const typeField = document.getElementById('skill_languageOwn_type');
                const language = typeField?.value?.trim() || 'own';
                skillName = `Language (Own: ${language})`;
                skillLookupName = 'Language Own'; // For base chance lookup
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_languageOwn';
            } else if (skillId === 'skill_fighting' || skillId === 'skill_fighting_dup') {
                // Fighting (Brawl) should roll as "Brawling" (incl. duplicates)
                skillName = 'Brawling';
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_fighting';
            } else if (skillId === 'skill_artCraft') {
                // Art/Craft - include the type in display name but use 'Art' for base chance lookup
                const typeField = document.getElementById('skill_artCraft_type');
                const artType = typeField?.value?.trim() || '';
                skillName = artType ? 'Art ' + artType : 'Art';
                skillLookupName = 'Art'; // Always use 'Art' for base chance lookup (5%)
                actualSkillField = field; // This IS the percentage field
                checkboxId = 'check_artCraft';
            } else if (skillId === 'skill_artCraft_type') {
                // Double-clicked on Art/Craft type field - trigger roll from percentage field
                const typeField = field; // This IS the type field
                const artType = typeField?.value?.trim() || '';
                skillName = artType ? 'Art ' + artType : 'Art';
                skillLookupName = 'Art'; // Always use 'Art' for base chance lookup (5%)
                actualSkillField = document.getElementById('skill_artCraft'); // Get percentage field
                checkboxId = 'check_artCraft';
            } else {
                // Regular skill - extract from ID
                skillName = skillId.replace('skill_', '').replace(/_/g, ' ');
                // Capitalize first letter
                skillName = skillName.charAt(0).toUpperCase() + skillName.slice(1);
                checkboxId = 'check_' + skillId.replace('skill_', '');
            }

            // Get the actual field value from the percentage field
            const fieldValue = actualSkillField?.value?.trim() || '';

            // Find corresponding checkbox
            const skillCheckbox = document.getElementById(checkboxId);
            const xpChecked = skillCheckbox?.checked || false;

            // Determine skill value - use field value, then base value
            let finalSkillValue;
            const baseChance = getSkillBaseValue(skillLookupName || skillName) || 0;

            if (!fieldValue || fieldValue === '' || fieldValue === '0') {
                // Field is empty or 0 - use base chance if available
                if (baseChance > 0) {
                    finalSkillValue = baseChance;
                } else {
                    // No base chance either - automatic fail (0%)
                    finalSkillValue = 0;
                }
            } else {
                // Has value - check if it's math or number
                const hasMath = /[+\-*/]/.test(fieldValue);

                if (hasMath) {
                    // Math expression - use as is
                    try {
                        finalSkillValue = Math.round(eval(fieldValue));
                    } catch (e) {
                        alert('Invalid skill value expression');
                        return;
                    }
                } else {
                    // Simple number
                    finalSkillValue = parseInt(fieldValue);
                    if (isNaN(finalSkillValue)) {
                        // If parse failed, try base chance
                        finalSkillValue = baseChance > 0 ? baseChance : 0;
                    }
                }
            }

            // Normal skill roll (experience rolls moved to checkbox uncheck event)
            // Send to server - normal popup will be shown via polling system

            // Send to server using final calculated value
            const quotedExpression = `"${skillName}"${finalSkillValue}`;

            const result = await rollDiceOnServer(quotedExpression);
            result.expression = quotedExpression;

            // Normal popup will show the result via polling
            // (removed custom skill notification to avoid duplicate popups)

            // Briefly highlight the field
            field.style.background = 'rgba(76, 175, 80, 0.3)';
            setTimeout(() => {
                field.style.background = '';
            }, 300);
        });
    });

    // Add tooltips to XP checkboxes
    const xpCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="check_"]');
    xpCheckboxes.forEach(checkbox => {
        const checkboxId = checkbox.id;

        // Skip weapon checkboxes
        if (checkboxId.includes('weapon')) {
            return;
        }

        // Get the skill ID from checkbox ID
        const skillId = checkboxId.replace('check_', 'skill_');
        let tooltipText = '';

        // Custom skills
        const customMatch = checkboxId.match(/check_custom(\d+)/);
        if (customMatch) {
            const num = customMatch[1];
            const nameField = document.getElementById('skill_custom' + num + '_name');
            const skillName = nameField?.value?.trim() || 'Custom Skill';
            tooltipText = `${skillName} - XP checkbox`;

            // Store reference for dynamic updates
            if (!window._customTooltipCheckboxes) window._customTooltipCheckboxes = {};
            if (!window._customTooltipCheckboxes[num]) window._customTooltipCheckboxes[num] = [];
            window._customTooltipCheckboxes[num].push(checkbox);
        }
        // Pilot
        else if (checkboxId === 'check_pilot') {
            const typeField = document.getElementById('skill_pilot_type');
            const pilotType = typeField?.value?.trim();
            tooltipText = pilotType ? `Pilot (${pilotType}) - XP checkbox` : 'Pilot - XP checkbox';

            if (!window._pilotTooltipFields) window._pilotTooltipFields = [];
            window._pilotTooltipFields.push(checkbox);
        }
        // Drive
        else if (checkboxId === 'check_drive') {
            const typeField = document.getElementById('skill_drive_type');
            const driveType = typeField?.value?.trim();
            tooltipText = driveType ? `Drive (${driveType}) - XP checkbox` : 'Drive - XP checkbox';

            if (!window._driveTooltipFields) window._driveTooltipFields = [];
            window._driveTooltipFields.push(checkbox);
        }
        // Read/Write 1-3
        else if (checkboxId.match(/check_readWrite[123]/)) {
            const match = checkboxId.match(/check_readWrite(\d+)/);
            if (match) {
                const num = match[1];
                const typeField = document.getElementById(`skill_readWrite${num}_type`);
                const language = typeField?.value?.trim();
                tooltipText = language ? `Read/Write (${language}) - XP checkbox` : 'Read/Write - XP checkbox';

                if (!window[`_readWrite${num}TooltipFields`]) window[`_readWrite${num}TooltipFields`] = [];
                window[`_readWrite${num}TooltipFields`].push(checkbox);
            }
        }
        // Speak 1-2
        else if (checkboxId.match(/check_speak[12]/)) {
            const match = checkboxId.match(/check_speak(\d+)/);
            if (match) {
                const num = match[1];
                const typeField = document.getElementById(`skill_speak${num}_type`);
                const language = typeField?.value?.trim();
                tooltipText = language ? `Speak (${language}) - XP checkbox` : 'Speak - XP checkbox';

                if (!window[`_speak${num}TooltipFields`]) window[`_speak${num}TooltipFields`] = [];
                window[`_speak${num}TooltipFields`].push(checkbox);
            }
        }
        // Standard skills
        else {
            const skillName = checkboxId.replace('check_', '').replace(/([A-Z])/g, ' $1').trim();
            tooltipText = `${skillName} - XP checkbox`;
        }

        if (tooltipText) {
            checkbox.title = tooltipText;
        }
    });

    // Add dynamic tooltip updates for Pilot and Drive specializations
    const pilotTypeField = document.getElementById('skill_pilot_type');
    if (pilotTypeField && window._pilotTooltipFields) {
        const updatePilotTooltips = () => {
            const pilotType = pilotTypeField.value?.trim();
            const displayName = pilotType ? `Pilot (${pilotType})` : 'Pilot';
            window._pilotTooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        pilotTypeField.addEventListener('input', updatePilotTooltips);
        pilotTypeField.addEventListener('change', updatePilotTooltips);
        // Initialize tooltips on load
        updatePilotTooltips();
    }

    const driveTypeField = document.getElementById('skill_drive_type');
    if (driveTypeField && window._driveTooltipFields) {
        const updateDriveTooltips = () => {
            const driveType = driveTypeField.value?.trim();
            const displayName = driveType ? `Drive (${driveType})` : 'Drive';
            window._driveTooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        driveTypeField.addEventListener('input', updateDriveTooltips);
        driveTypeField.addEventListener('change', updateDriveTooltips);
        // Initialize tooltips on load
        updateDriveTooltips();
    }

    // Read/Write 1-3 dynamic tooltip updates
    const readWrite1TypeField = document.getElementById('skill_readWrite1_type');
    if (readWrite1TypeField && window._readWrite1TooltipFields) {
        const updateTooltips = () => {
            const language = readWrite1TypeField.value?.trim();
            const displayName = language ? `Read/Write (${language})` : 'Read/Write';
            window._readWrite1TooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        readWrite1TypeField.addEventListener('input', updateTooltips);
        readWrite1TypeField.addEventListener('change', updateTooltips);
        // Initialize tooltips on load
        updateTooltips();
    }

    const readWrite2TypeField = document.getElementById('skill_readWrite2_type');
    if (readWrite2TypeField && window._readWrite2TooltipFields) {
        const updateTooltips = () => {
            const language = readWrite2TypeField.value?.trim();
            const displayName = language ? `Read/Write (${language})` : 'Read/Write';
            window._readWrite2TooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        readWrite2TypeField.addEventListener('input', updateTooltips);
        readWrite2TypeField.addEventListener('change', updateTooltips);
        // Initialize tooltips on load
        updateTooltips();
    }

    const readWrite3TypeField = document.getElementById('skill_readWrite3_type');
    if (readWrite3TypeField && window._readWrite3TooltipFields) {
        const updateTooltips = () => {
            const language = readWrite3TypeField.value?.trim();
            const displayName = language ? `Read/Write (${language})` : 'Read/Write';
            window._readWrite3TooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        readWrite3TypeField.addEventListener('input', updateTooltips);
        readWrite3TypeField.addEventListener('change', updateTooltips);
        // Initialize tooltips on load
        updateTooltips();
    }

    // Speak 1-2 dynamic tooltip updates
    const speak1TypeField = document.getElementById('skill_speak1_type');
    if (speak1TypeField && window._speak1TooltipFields) {
        const updateTooltips = () => {
            const language = speak1TypeField.value?.trim();
            const displayName = language ? `Speak (${language})` : 'Speak';
            window._speak1TooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        speak1TypeField.addEventListener('input', updateTooltips);
        speak1TypeField.addEventListener('change', updateTooltips);
        // Initialize tooltips on load
        updateTooltips();
    }

    const speak2TypeField = document.getElementById('skill_speak2_type');
    if (speak2TypeField && window._speak2TooltipFields) {
        const updateTooltips = () => {
            const language = speak2TypeField.value?.trim();
            const displayName = language ? `Speak (${language})` : 'Speak';
            window._speak2TooltipFields.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        };
        speak2TypeField.addEventListener('input', updateTooltips);
        speak2TypeField.addEventListener('change', updateTooltips);
        // Initialize tooltips on load
        updateTooltips();
    }

    // Custom skills (custom0-6) dynamic tooltip updates
    for (let i = 0; i <= 6; i++) {
        const nameField = document.getElementById(`skill_custom${i}_name`);
        if (nameField) {
            const updateCustomTooltips = () => {
                const customName = nameField.value?.trim() || 'Custom Skill';

                // Update XP checkboxes
                if (window._customTooltipCheckboxes && window._customTooltipCheckboxes[i]) {
                    window._customTooltipCheckboxes[i].forEach(checkbox => {
                        checkbox.title = `${customName} - XP checkbox`;
                    });
                }

                // Update skill value and default fields
                if (window._customTooltipFields && window._customTooltipFields[i]) {
                    window._customTooltipFields[i].forEach(field => {
                        field.title = `${customName} - Double-click to roll`;
                    });
                }
            };
            nameField.addEventListener('input', updateCustomTooltips);
            nameField.addEventListener('change', updateCustomTooltips);
            // Initialize tooltips on load
            updateCustomTooltips();
        }
    }

    // Mark listeners as attached (use window. prefix for consistency)
    window.skillRollListenersAttached = true;
}

// Function to refresh all skill tooltips (call after data loads)
function refreshAllSkillTooltips() {
    // Pilot
    const pilotTypeField = document.getElementById('skill_pilot_type');
    if (pilotTypeField && window._pilotTooltipFields) {
        const pilotType = pilotTypeField.value?.trim();
        const displayName = pilotType ? `Pilot (${pilotType})` : 'Pilot';
        window._pilotTooltipFields.forEach(field => {
            const isCheckbox = field.type === 'checkbox';
            field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
        });
    }

    // Drive
    const driveTypeField = document.getElementById('skill_drive_type');
    if (driveTypeField && window._driveTooltipFields) {
        const driveType = driveTypeField.value?.trim();
        const displayName = driveType ? `Drive (${driveType})` : 'Drive';
        window._driveTooltipFields.forEach(field => {
            const isCheckbox = field.type === 'checkbox';
            field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
        });
    }

    // Read/Write 1-3
    for (let i = 1; i <= 3; i++) {
        const typeField = document.getElementById(`skill_readWrite${i}_type`);
        const fieldsArray = window[`_readWrite${i}TooltipFields`];
        if (typeField && fieldsArray) {
            const language = typeField.value?.trim();
            const displayName = language ? `Read/Write (${language})` : 'Read/Write';
            fieldsArray.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        }
    }

    // Speak 1-2
    for (let i = 1; i <= 2; i++) {
        const typeField = document.getElementById(`skill_speak${i}_type`);
        const fieldsArray = window[`_speak${i}TooltipFields`];
        if (typeField && fieldsArray) {
            const language = typeField.value?.trim();
            const displayName = language ? `Speak (${language})` : 'Speak';
            fieldsArray.forEach(field => {
                const isCheckbox = field.type === 'checkbox';
                field.title = isCheckbox ? `${displayName} - XP checkbox` : `${displayName} - Double-click to roll`;
            });
        }
    }

    // Custom skills 0-6
    for (let i = 0; i <= 6; i++) {
        const nameField = document.getElementById(`skill_custom${i}_name`);
        if (nameField) {
            const customName = nameField.value?.trim() || 'Custom Skill';

            // Update XP checkboxes
            if (window._customTooltipCheckboxes && window._customTooltipCheckboxes[i]) {
                window._customTooltipCheckboxes[i].forEach(checkbox => {
                    checkbox.title = `${customName} - XP checkbox`;
                });
            }

            // Update skill value and default fields
            if (window._customTooltipFields && window._customTooltipFields[i]) {
                window._customTooltipFields[i].forEach(field => {
                    field.title = `${customName} - Double-click to roll`;
                });
            }
        }
    }
}

// Make function globally accessible
window.refreshAllSkillTooltips = refreshAllSkillTooltips;

// Helper function to substitute DB in damage expressions with actual damage bonus
function substituteDamageBonus(damageString) {
    const damageBonusField = document.getElementById('damageBonus');
    const damageBonus = damageBonusField?.value?.trim() || 'none';
    const damageBonusLower = damageBonus.toLowerCase();

    // Check for "half DB" or "1/2 DB" first (case insensitive)
    if (/(?:half|1\/2)\s*DB/i.test(damageString)) {
        if (damageBonusLower === 'none' || damageBonus === '') {
            // Remove "half DB" or "1/2 DB" entirely if damage bonus is none
            return damageString.replace(/\+?\s*(?:half|1\/2)\s*DB/gi, '').trim();
        }
        // Substitute with damage bonus /2 (e.g., +1D6 becomes +1D6/2)
        const halfDB = `${damageBonus}/2`;
        return damageString.replace(/\+?\s*(?:half|1\/2)\s*DB/gi, halfDB).trim();
    }

    // Check for regular "DB" (case insensitive)
    if (/DB/i.test(damageString)) {
        if (damageBonusLower === 'none' || damageBonus === '') {
            // Remove "DB" entirely if damage bonus is none
            // Also remove any preceding + sign
            return damageString.replace(/\+?\s*DB/gi, '').trim();
        }
        // Substitute DB with actual damage bonus
        return damageString.replace(/\+?\s*DB/gi, damageBonus).trim();
    }

    // No DB found, return original
    return damageString;
}

// Add click-to-roll functionality on weapon fields
function addClickToRollOnWeapons() {
    // Prevent duplicate listener attachment
    // Use window. prefix so system-selection.js can reset this flag when switching systems
    if (window.weaponRollListenersAttached) {
        return;
    }

    // Add double-click handlers to weapon attack fields for attack rolling
    const attackFields = document.querySelectorAll('.weapon-attack-field');

    attackFields.forEach((field) => {
        // Extract weapon number from field ID (e.g., weapon1_attack -> 1, weapon11_attack -> 11)
        // This works for both standard (1-10) and 1990s (1-9, 11-19) layouts
        const idMatch = field.id.match(/weapon(\d+)_attack/);
        const weaponNum = idMatch ? parseInt(idMatch[1]) : 0;
        if (!weaponNum) return;

        // Determine weapon name for tooltip
        const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);
        // Fixed weapon names for 1990s melee weapons (weapons 1-4 have no name field in 1990s)
        const fixedWeaponNames = {
            1: 'Fist/Punch',
            2: 'Head Butt',
            3: 'Kick',
            4: 'Grapple'
        };
        // Use: name field value > fixed name if no name field exists > fallback
        // This works because 1990s weapons 1-4 don't have name fields (they're fixed weapons)
        const tooltipWeaponName = weaponNameField?.value || (!weaponNameField && fixedWeaponNames[weaponNum]) || `Weapon ${weaponNum}`;

        // Add visual indicator with weapon name
        field.title = `${tooltipWeaponName} - Double-click to roll attack`;

        // Update attack tooltip dynamically when weapon name changes
        if (weaponNameField && !weaponNameField.dataset.atkTooltipListenerAttached) {
            weaponNameField.addEventListener('input', () => {
                const newName = weaponNameField.value || `Weapon ${weaponNum}`;
                field.title = `${newName} - Double-click to roll attack`;
            });
            weaponNameField.dataset.atkTooltipListenerAttached = 'true';
        }

        // Double-click on attack field - roll attack on SERVER
        field.addEventListener('dblclick', async function (e) {
            e.preventDefault();
            showRollDetectedCursor();

            const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);
            const weaponImpaleField = document.getElementById(`weapon${weaponNum}_impale`);
            const weaponCheckbox = document.getElementById(`check_weapon${weaponNum}`);

            // 1990s fixed weapon names (weapons 1-4 have no name field)
            const fixedWeaponNames = {
                1: 'Fist/Punch',
                2: 'Head Butt',
                3: 'Kick',
                4: 'Grapple'
            };
            const is1990s = document.body.classList.contains('system-coc-1990s');
            const weaponName = weaponNameField?.value || (is1990s && fixedWeaponNames[weaponNum]) || `Weapon ${weaponNum}`;
            let attackValue = field.value.trim();

            // If attack value is empty, try to get value from linked skill or base chance
            if (!attackValue && is1990s) {
                // 1990s: Check for explicit weapon-skill link first
                const linkedSkill = field.dataset.weaponSkill;
                if (linkedSkill) {
                    // Map skill name to field ID
                    const skillToFieldMap = {
                        'Brawl': 'skill_club',
                        'Club': 'skill_club',
                        'Blackjack': 'skill_club',
                        'Fist': 'skill_club',
                        'Kick': 'skill_club',
                        'Headbutt': 'skill_club',
                        'Grapple': 'skill_club',
                        'Sword': 'skill_sword',
                        'Sabre': 'skill_sword',
                        'Knife': 'skill_knife',
                        'Axe': 'skill_axe',
                        'Martial Arts': 'skill_martialArts',
                        'Dodge': 'skill_dodge',
                        'Throw': 'skill_throw',
                        'Handgun': 'skill_handgun',
                        'Rifle': 'skill_rifle',
                        'Shotgun': 'skill_shotgun',
                        'SMG': 'skill_smg',
                        'Machine Gun': 'skill_machineGun',
                        'Electrical Repair': 'skill_electricalRepair'
                    };
                    const skillFieldId = skillToFieldMap[linkedSkill];
                    if (skillFieldId && typeof window.getSkillValueOrBaseChance1990s === 'function') {
                        const skillValue = window.getSkillValueOrBaseChance1990s(skillFieldId, linkedSkill);
                        if (skillValue && skillValue !== '0') {
                            attackValue = skillValue;
                            field.value = attackValue;
                            if (typeof window.handleAttackChange === 'function') {
                                window.handleAttackChange(weaponNum);
                            }
                        }
                    } else if (linkedSkill === 'DEX x5') {
                        const dexField = document.getElementById('dex');
                        attackValue = String((parseInt(dexField?.value) || 0) * 5);
                        if (attackValue !== '0') {
                            field.value = attackValue;
                            if (typeof window.handleAttackChange === 'function') {
                                window.handleAttackChange(weaponNum);
                            }
                        }
                    }
                }

                // If still no value, try weapon database skill
                if (!attackValue) {
                    const weaponDb = window.getWeaponDatabase ? window.getWeaponDatabase() : {};
                    const weaponData = weaponDb[weaponName];
                    if (weaponData && weaponData.skill) {
                        const skillToFieldMap = {
                            'Brawl': 'skill_club',
                            'Club': 'skill_club',
                            'Blackjack': 'skill_club',
                            'Fist': 'skill_club',
                            'Kick': 'skill_club',
                            'Headbutt': 'skill_club',
                            'Grapple': 'skill_club',
                            'Sword': 'skill_sword',
                            'Sabre': 'skill_sword',
                            'Knife': 'skill_knife',
                            'Axe': 'skill_axe',
                            'Martial Arts': 'skill_martialArts',
                            'Dodge': 'skill_dodge',
                            'Throw': 'skill_throw',
                            'Handgun': 'skill_handgun',
                            'Rifle': 'skill_rifle',
                            'Shotgun': 'skill_shotgun',
                            'SMG': 'skill_smg',
                            'Machine Gun': 'skill_machineGun',
                            'Electrical Repair': 'skill_electricalRepair'
                        };
                        const skillFieldId = skillToFieldMap[weaponData.skill];
                        if (skillFieldId && typeof window.getSkillValueOrBaseChance1990s === 'function') {
                            const skillValue = window.getSkillValueOrBaseChance1990s(skillFieldId, weaponData.skill);
                            if (skillValue && skillValue !== '0') {
                                attackValue = skillValue;
                                field.value = attackValue;
                                if (typeof window.handleAttackChange === 'function') {
                                    window.handleAttackChange(weaponNum);
                                }
                            }
                        }
                    }
                }
            } else if (!attackValue) {
                // Non-1990s: Use old method
                const weaponDb = window.getWeaponDatabase ? window.getWeaponDatabase() : {};
                const weaponData = weaponDb[weaponName];
                if (weaponData && weaponData.skill) {
                    let baseChance = '';
                    if (window.getSkillBaseValue) {
                        baseChance = window.getSkillBaseValue(weaponData.skill);
                    }
                    if (!baseChance && window.ruleset?.getSkillBaseChance) {
                        baseChance = window.ruleset.getSkillBaseChance(weaponData.skill);
                    }
                    if (baseChance) {
                        attackValue = String(baseChance);
                        field.value = attackValue;
                        if (typeof window.handleAttackChange === 'function') {
                            window.handleAttackChange(weaponNum);
                        }
                    }
                }
            }

            // For 1990s fixed weapons (1-4), use base chance if no attack value
            if (!attackValue && is1990s && weaponNum >= 1 && weaponNum <= 4) {
                const fixedWeaponBaseChances = {
                    1: 50,  // Fist/Punch
                    2: 10,  // Head Butt
                    3: 25,  // Kick
                    4: 25   // Grapple
                };
                attackValue = String(fixedWeaponBaseChances[weaponNum]);
                field.value = attackValue;
            }

            if (!attackValue) {
                if (typeof showCustomAlert === 'function') {
                    showCustomAlert('Enter an attack value first', { title: 'No Attack Value', type: 'warning', icon: '⚔️' });
                }
                return;
            }

            // Parse attack value (support math expressions)
            let finalAttackValue;
            const hasMath = /[+\-*/]/.test(attackValue);

            if (hasMath) {
                try {
                    finalAttackValue = Math.round(eval(attackValue));
                } catch (e) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('Invalid attack value expression', { title: 'Invalid Value', type: 'error', icon: '❌' });
                    }
                    return;
                }
            } else {
                finalAttackValue = parseInt(attackValue);
                if (isNaN(finalAttackValue) || finalAttackValue < 1) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('Invalid attack value', { title: 'Invalid Value', type: 'error', icon: '❌' });
                    }
                    return;
                }
            }

            // Roll attack on server using quoted format like skills
            const quotedExpression = `"${weaponName}"${finalAttackValue}`;
            const result = await rollDiceOnServer(quotedExpression);
            result.expression = quotedExpression;

            // Don't parse response - result will come via polling
            // Just show pending notification like skills do

            // Highlight field briefly
            field.style.background = 'rgba(76, 175, 80, 0.3)';
            setTimeout(() => {
                field.style.background = '';
            }, 300);
        });

        // Add right-click context menu for weapon attack rolls
        field.addEventListener('contextmenu', function (e) {
            const is7e = document.body.classList.contains('system-coc-7e') ||
                         document.body.classList.contains('system-coc-7e-1920');
            const is4e = document.body.classList.contains('system-coc-4e');
            const isNow = document.body.classList.contains('system-cthulhu-now');
            const is1990sCtx = document.body.classList.contains('system-coc-1990s');
            const is1890sCtx = document.body.classList.contains('system-coc-5e-1890s');

            // For 1990s/1890s weapons 5-9 and 11-19, use the weapon skill context menu instead
            // This provides integrated roll + skill linking functionality
            if ((is1990sCtx || is1890sCtx) && ((weaponNum >= 5 && weaponNum <= 9) || (weaponNum >= 11 && weaponNum <= 19))) {
                if (typeof window.showWeaponSkillContextMenu === 'function') {
                    e.preventDefault();
                    e.stopPropagation();
                    window.showWeaponSkillContextMenu(e, weaponNum);
                    return;
                }
            }

            const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);
            // 1990s/1890s fixed weapon names (weapons 1-4 have no name field)
            const fixedNames = { 1: 'Fist/Punch', 2: 'Head Butt', 3: 'Kick', 4: 'Grapple' };
            const weaponName = weaponNameField?.value || ((is1990sCtx || is1890sCtx) && fixedNames[weaponNum]) || `Weapon ${weaponNum}`;
            let attackValue = parseInt(field.value) || 0;

            // If attack value is 0, try to get base chance from weapon's skill
            if (attackValue === 0) {
                const weaponDb = window.getWeaponDatabase ? window.getWeaponDatabase() : {};
                const weaponData = weaponDb[weaponName];
                if (weaponData && weaponData.skill) {
                    let baseChance = 0;
                    if (window.getSkillBaseValue) {
                        baseChance = window.getSkillBaseValue(weaponData.skill) || 0;
                    }
                    if (!baseChance && window.ruleset?.getSkillBaseChance) {
                        baseChance = window.ruleset.getSkillBaseChance(weaponData.skill) || 0;
                    }
                    if (baseChance) {
                        attackValue = parseInt(baseChance);
                    }
                }
            }

            // 1990s/1890s fixed weapon help keys (weapons 1-4)
            const fixedHelpKeys = { 1: 'skill_fistpunch', 2: 'skill_headbutt', 3: 'skill_kick', 4: 'skill_grapple' };
            const helpKey = ((is1990sCtx || is1890sCtx) && fixedHelpKeys[weaponNum]) || 'skill_combat';

            if (is7e) {
                // Show full context menu with Regular/Hard/Extreme for 7e
                showSkillStatContextMenu(e, weaponName, attackValue, helpKey, true);
            } else if (is4e || isNow || is1990sCtx || is1890sCtx) {
                // Show simple roll menu for 4e, Cthulhu Now, 1990s, and 1890s
                showSimpleSkillContextMenu(e, weaponName, attackValue, helpKey, true);
            }
        });
    });

    // Add DOUBLE-CLICK handlers to weapon half/fifth fields for Hard/Extreme rolls (7e)
    for (let i = 1; i <= 7; i++) {
        const weaponNum = i; // Capture weapon number for closure
        const halfField = document.getElementById(`weapon${weaponNum}_half`);
        const fifthField = document.getElementById(`weapon${weaponNum}_fifth`);

        if (halfField) {
            halfField.title = 'Double-click to roll Hard (half) attack';
            halfField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                e.stopPropagation();
                showRollDetectedCursor();

                // Get weapon name from the weapon name field
                const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);
                const weaponName = weaponNameField?.value?.trim();

                if (!weaponName) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('Enter a weapon name first', { title: 'No Weapon', type: 'warning', icon: '⚔️' });
                    }
                    return;
                }

                // Get half value, or calculate from base attack if empty
                let halfValue = parseInt(this.value) || 0;
                if (halfValue <= 0) {
                    const attackField = document.getElementById(`weapon${weaponNum}_attack`);
                    const baseAttack = parseInt(attackField?.value) || 0;
                    halfValue = Math.floor(baseAttack / 2);
                }

                if (halfValue <= 0) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('No attack value to roll', { title: 'No Attack Value', type: 'warning', icon: '⚔️' });
                    }
                    return;
                }

                // Roll using weapon name with (Hard) suffix
                const quotedExpression = `"${weaponName} (Hard)"${halfValue}`;
                await rollDiceOnServer(quotedExpression);

                // Highlight field briefly
                this.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    this.style.background = '';
                }, 300);
            });
        }

        if (fifthField) {
            fifthField.title = 'Double-click to roll Extreme (fifth) attack';
            fifthField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                e.stopPropagation();
                showRollDetectedCursor();

                // Get weapon name from the weapon name field
                const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);
                const weaponName = weaponNameField?.value?.trim();

                if (!weaponName) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('Enter a weapon name first', { title: 'No Weapon', type: 'warning', icon: '⚔️' });
                    }
                    return;
                }

                // Get fifth value, or calculate from base attack if empty
                let fifthValue = parseInt(this.value) || 0;
                if (fifthValue <= 0) {
                    const attackField = document.getElementById(`weapon${weaponNum}_attack`);
                    const baseAttack = parseInt(attackField?.value) || 0;
                    fifthValue = Math.floor(baseAttack / 5);
                }

                if (fifthValue <= 0) {
                    if (typeof showCustomAlert === 'function') {
                        showCustomAlert('No attack value to roll', { title: 'No Attack Value', type: 'warning', icon: '⚔️' });
                    }
                    return;
                }

                // Roll using weapon name with (Extreme) suffix
                const quotedExpression = `"${weaponName} (Extreme)"${fifthValue}`;
                await rollDiceOnServer(quotedExpression);

                // Highlight field briefly
                this.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    this.style.background = '';
                }, 300);
            });
        }
    }

    // Add DOUBLE-CLICK handlers to weapon damage fields for damage rolling
    // Extended to 1-9 to support 1990s system (weapons 1-9 on left side)
    for (let i = 1; i <= 9; i++) {
        const damageField = document.getElementById(`weapon${i}_damage`);
        if (damageField) {
            // Determine weapon name for tooltip
            const fixedWeaponNamesDmgTooltip = { 1: 'Fist/Punch', 2: 'Head Butt', 3: 'Kick', 4: 'Grapple' };
            const weaponNameFieldTooltip = document.getElementById(`weapon${i}_name`);
            // Use: name field value > fixed name if no name field exists > fallback
            const tooltipWeaponNameDmg = weaponNameFieldTooltip?.value || (!weaponNameFieldTooltip && fixedWeaponNamesDmgTooltip[i]) || `Weapon ${i}`;
            damageField.title = `${tooltipWeaponNameDmg} - Double-click to roll damage`;

            // Update damage tooltip dynamically when weapon name changes
            if (weaponNameFieldTooltip && !weaponNameFieldTooltip.dataset.dmgTooltipListenerAttached) {
                const weaponIndex = i; // Capture for closure
                weaponNameFieldTooltip.addEventListener('input', () => {
                    const newName = weaponNameFieldTooltip.value || `Weapon ${weaponIndex}`;
                    damageField.title = `${newName} - Double-click to roll damage`;
                });
                weaponNameFieldTooltip.dataset.dmgTooltipListenerAttached = 'true';
            }

            damageField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();

                let damageValue = this.value.trim();
                if (!damageValue) return;

                // Get weapon name - check for 1990s fixed weapons first
                const is1990sDmg = document.body.classList.contains('system-coc-1990s');
                const fixedWeaponNamesDmg = { 1: 'Fist/Punch', 2: 'Head Butt', 3: 'Kick', 4: 'Grapple' };
                const weaponNameField = document.getElementById(`weapon${i}_name`);
                const weaponName = weaponNameField?.value || (is1990sDmg && fixedWeaponNamesDmg[i]) || `Weapon ${i}`;

                // Substitute DB with actual damage bonus before rolling
                let processedDamage = substituteDamageBonus(damageValue);

                // Extract text modifiers like "burn", "fire", "stun" etc. from the end
                // Pattern matches text words at the end that aren't dice notation
                // Handles both "1D6+1D3 burn" (space) and "1D6+burn" (no space)
                let textModifier = '';
                const textModMatch = processedDamage.match(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i);
                if (textModMatch) {
                    textModifier = textModMatch[1];
                    // Remove the text modifier from the dice expression (including preceding + or space)
                    processedDamage = processedDamage.replace(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i, '').trim();
                }

                // Normalize dice notation when sending with label: D4 → 1D4, D10 → 1D10
                // This is only needed when combining with weapon name label
                // The standalone dice roller handles D4 fine, but labeled expressions need 1D4
                let normalizedDamage = processedDamage.replace(/(^|[+\-*/\(\)\s])D(\d+)/gi, '$11D$2');

                // Roll damage on server with weapon name and "Damage" label: "Foil Damage"1D6
                const quotedDamageExpression = `"${weaponName} Damage"${normalizedDamage}`;
                const result = await rollDiceOnServer(quotedDamageExpression);

                // Parse server response
                const parsed = parseServerResponse(result.serverResponse);

                let damageTotal = '?';
                if (parsed && parsed.result) {
                    damageTotal = parsed.result;
                } else if (result.total !== undefined) {
                    damageTotal = result.total;
                }

                // Add text modifier back to the result for display
                if (textModifier) {
                    damageTotal = `${damageTotal} ${textModifier}`;
                }

                // Only show notification if we got a valid result (not "?")
                if (damageTotal !== '?' && damageTotal !== '? ' + textModifier) {
                    showDamageNotification(weaponName, damageValue, damageTotal);
                }

                // Highlight field
                damageField.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    damageField.style.background = '';
                }, 500);
            });

            // Add right-click context menu for weapon damage rolls (4e, Now, 7e, and 1990s)
            damageField.addEventListener('contextmenu', function (e) {
                const is7e = document.body.classList.contains('system-coc-7e') ||
                             document.body.classList.contains('system-coc-7e-1920');
                const is4e = document.body.classList.contains('system-coc-4e');
                const isNow = document.body.classList.contains('system-cthulhu-now');
                const is1990sCtxDmg = document.body.classList.contains('system-coc-1990s');
                const is1890sCtxDmg = document.body.classList.contains('system-coc-5e-1890s');

                if (is4e || isNow || is7e || is1990sCtxDmg || is1890sCtxDmg) {
                    // Get weapon name - check for 1990s/1890s fixed weapons first
                    const fixedNamesDmgCtx = { 1: 'Fist/Punch', 2: 'Head Butt', 3: 'Kick', 4: 'Grapple' };
                    const weaponNameField = document.getElementById(`weapon${i}_name`);
                    const weaponName = weaponNameField?.value || ((is1990sCtxDmg || is1890sCtxDmg) && fixedNamesDmgCtx[i]) || `Weapon ${i}`;
                    const damageValue = damageField.value.trim();
                    if (damageValue) {
                        showDamageContextMenu(e, weaponName, damageValue);
                    }
                }
            });
        }
    }

    // Add DOUBLE-CLICK and RIGHT-CLICK handlers to weapon damage fields 11-19 for damage rolling
    // These are the right-side firearms in 1990s and other systems
    for (let i = 11; i <= 19; i++) {
        const damageField = document.getElementById(`weapon${i}_damage`);
        if (damageField) {
            // Get weapon name for tooltip - weapons 11-19 always have name fields (no fixed names)
            const weaponNameFieldTooltip11_19 = document.getElementById(`weapon${i}_name`);
            const tooltipWeaponName11_19 = weaponNameFieldTooltip11_19?.value || `Weapon ${i}`;
            damageField.title = `${tooltipWeaponName11_19} - Double-click to roll damage`;

            // Update damage tooltip dynamically when weapon name changes
            if (weaponNameFieldTooltip11_19 && !weaponNameFieldTooltip11_19.dataset.dmgTooltipListenerAttached) {
                const weaponIndex = i; // Capture for closure
                weaponNameFieldTooltip11_19.addEventListener('input', () => {
                    const newName = weaponNameFieldTooltip11_19.value || `Weapon ${weaponIndex}`;
                    damageField.title = `${newName} - Double-click to roll damage`;
                });
                weaponNameFieldTooltip11_19.dataset.dmgTooltipListenerAttached = 'true';
            }

            damageField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();

                let damageValue = this.value.trim();
                if (!damageValue) return;

                // Get weapon name - weapons 11-19 always have name fields (no fixed names)
                const weaponNameField = document.getElementById(`weapon${i}_name`);
                const weaponName = weaponNameField?.value || `Weapon ${i}`;

                // Substitute DB with actual damage bonus before rolling
                let processedDamage = substituteDamageBonus(damageValue);

                // Extract text modifiers like "burn", "fire", "stun" etc. from the end
                // Pattern matches text words at the end that aren't dice notation
                // Handles both "1D6+1D3 burn" (space) and "1D6+burn" (no space)
                let textModifier = '';
                const textModMatch = processedDamage.match(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i);
                if (textModMatch) {
                    textModifier = textModMatch[1];
                    // Remove the text modifier from the dice expression (including preceding + or space)
                    processedDamage = processedDamage.replace(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i, '').trim();
                }

                // Normalize dice notation when sending with label: D4 → 1D4, D10 → 1D10
                // This is only needed when combining with weapon name label
                // The standalone dice roller handles D4 fine, but labeled expressions need 1D4
                let normalizedDamage = processedDamage.replace(/(^|[+\-*/\(\)\s])D(\d+)/gi, '$11D$2');

                // Roll damage on server with weapon name and "Damage" label: "Foil Damage"1D6
                const quotedDamageExpression = `"${weaponName} Damage"${normalizedDamage}`;
                const result = await rollDiceOnServer(quotedDamageExpression);

                // Parse server response
                const parsed = parseServerResponse(result.serverResponse);

                let damageTotal = '?';
                if (parsed && parsed.result) {
                    damageTotal = parsed.result;
                } else if (result.total !== undefined) {
                    damageTotal = result.total;
                }

                // Add text modifier back to the result for display
                if (textModifier) {
                    damageTotal = `${damageTotal} ${textModifier}`;
                }

                // Only show notification if we got a valid result (not "?")
                if (damageTotal !== '?' && damageTotal !== '? ' + textModifier) {
                    showDamageNotification(weaponName, damageValue, damageTotal);
                }

                // Highlight field
                damageField.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    damageField.style.background = '';
                }, 500);
            });

            // Add right-click context menu for weapon damage rolls (4e, Now, 7e, 1990s, and 1890s)
            damageField.addEventListener('contextmenu', function (e) {
                const is7e = document.body.classList.contains('system-coc-7e') ||
                             document.body.classList.contains('system-coc-7e-1920');
                const is4e = document.body.classList.contains('system-coc-4e');
                const isNow = document.body.classList.contains('system-cthulhu-now');
                const is1990sCtxDmg11 = document.body.classList.contains('system-coc-1990s');
                const is1890sCtxDmg11 = document.body.classList.contains('system-coc-5e-1890s');

                if (is4e || isNow || is7e || is1990sCtxDmg11 || is1890sCtxDmg11) {
                    const weaponNameField = document.getElementById(`weapon${i}_name`);
                    const weaponName = weaponNameField?.value || `Weapon ${i}`;
                    const damageValue = damageField.value.trim();
                    if (damageValue) {
                        showDamageContextMenu(e, weaponName, damageValue);
                    }
                }
            });
        }
    }

    // Mark listeners as attached (use window. prefix so system-selection.js can reset)
    window.weaponRollListenersAttached = true;
}

// Show damage roll notification
function showDamageNotification(weaponName, expression, total) {
    const message = `${weaponName} Damage = ${total}`;
    const bgColor = '#FF9800'; // Orange for damage
    const textColor = 'white';

    // Calculate position based on existing notifications
    let topPosition = NOTIFICATION_START_TOP;
    notificationStack.forEach(notif => {
        if (notif && document.body.contains(notif)) {
            topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
        }
    });

    // Create notification element
    const notification = document.createElement('div');
    notification.className = 'skill-roll-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${bgColor};
        color: ${textColor};
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 10000;
        font-size: 14px;
        font-weight: 500;
        max-width: 400px;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
    `;
    notification.textContent = message;

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Function to reposition all notifications
    function repositionNotifications() {
        let currentTop = NOTIFICATION_START_TOP;
        notificationStack = notificationStack.filter(notif => document.body.contains(notif));
        notificationStack.forEach(notif => {
            notif.style.top = `${currentTop}px`;
            currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
        });
    }

    // Remove after 6 seconds
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            if (document.body.contains(notification)) {
                document.body.removeChild(notification);
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }
        }, 300);
    }, 6000);
}
// Add double-click roll handlers for derived stats (Idea, Luck, Know, SAN)
function addDerivedStatRolls() {
    // Prevent duplicate listener attachment
    // Use window. prefix so system-selection.js can reset this flag when switching systems
    if (window.derivedStatRollListenersAttached) {
        return;
    }

    const derivedStats = [
        { id: 'idea', name: 'Idea' },
        { id: 'luck', name: 'Luck' },
        { id: 'know', name: 'Know' },
        { id: 'san', name: 'SAN' }
    ];

    derivedStats.forEach(stat => {
        const field = document.getElementById(stat.id);
        if (field) {
            const is7eSystem = document.body.classList.contains('system-coc-7e') ||
                document.body.classList.contains('system-coc-7e-1920') ||
                document.body.classList.contains('system-coc-7e-modern');

            if (stat.id === 'san' && is7eSystem) {
                field.title = 'Starting SAN; roll from checkbox grid. 20% indef uses current SAN baseline per interval.';
            } else {
                field.title = `${stat.name} - Double-click to roll`;
            }

            field.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();

                // Skip SAN rolling in 7E systems - use sanity checkbox grid instead
                if (stat.id === 'san' &&
                    (document.body.classList.contains('system-coc-7e') ||
                     document.body.classList.contains('system-coc-7e-1920') ||
                     document.body.classList.contains('system-coc-7e-modern'))) {
                    return;
                }

                const statValue = field.value.trim();
                if (!statValue) {
                    alert(`Enter a ${stat.name} value first`);
                    return;
                }

                // Check if the value contains math operators
                let parsedValue;
                if (/[+\-*/]/.test(statValue)) {
                    // Has math expression - evaluate it
                    try {
                        parsedValue = Math.round(eval(statValue));
                    } catch (e) {
                        alert('Invalid expression');
                        return;
                    }
                } else {
                    // Simple number
                    parsedValue = parseInt(statValue);
                }

                if (isNaN(parsedValue) || parsedValue < 1) {
                    alert('Invalid value');
                    return;
                }

                // Roll using quoted format: "StatName"Value
                const quotedExpression = `"${stat.name}"${parsedValue}`;
                const result = await rollDiceOnServer(quotedExpression);
                result.expression = quotedExpression;

                // Don't show notification here - it will show automatically via showDiceRollPopup
                // when the roll comes back through the polling system

                // Highlight field
                field.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    field.style.background = '';
                }, 300);
            });
        }
    });

    // Mark listeners as attached (use window. prefix so system-selection.js can reset)
    window.derivedStatRollListenersAttached = true;
}

// Add double-click roll handlers for characteristics (roll characteristic * 5)
function addCharacteristicRolls() {
    // Prevent duplicate listener attachment
    // Use window. prefix so system-selection.js can reset this flag when switching systems
    if (window.characteristicRollListenersAttached) {
        return;
    }
    const characteristics = [
        { id: 'str', name: 'STR' },
        { id: 'con', name: 'CON' },
        { id: 'siz', name: 'SIZ' },
        { id: 'dex', name: 'DEX' },
        { id: 'app', name: 'APP' },
        { id: 'int', name: 'INT' },
        { id: 'pow', name: 'POW' },
        { id: 'edu', name: 'EDU' }
    ];

    characteristics.forEach(char => {
        const field = document.getElementById(char.id);
        if (field) {
            field.title = `${char.name} - Double-click to roll`;

            field.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();

                const charValue = field.value.trim();
                if (!charValue) {
                    alert(`Enter a ${char.name} value first`);
                    return;
                }

                // Check if the value contains math operators
                let parsedValue;
                if (/[+\-*/]/.test(charValue)) {
                    // Has math expression - evaluate it
                    try {
                        parsedValue = Math.round(eval(charValue));
                    } catch (e) {
                        alert('Invalid expression');
                        return;
                    }
                } else {
                    // Simple number
                    parsedValue = parseInt(charValue);
                }

                if (isNaN(parsedValue) || parsedValue < 1) {
                    alert('Invalid value');
                    return;
                }

                // Check house rule for stat check method - read from localStorage for reliable remote updates
                const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
                const useD100 = houseRules.statsD100 === true;
                const is7th = document.body.classList.contains('system-coc-7e') || document.body.classList.contains('system-coc-7e-1920') || document.body.classList.contains('system-coc-7e-modern');

                let quotedExpression;
                if (useD100 || is7th) {
                    // House rule: Roll 1D100 vs Target. 
                    // For 7th Edition (0-100 scale), do NOT multiply. For others (3-18 scale), multiply by 5.
                    const targetValue = is7th ? parsedValue : parsedValue * 5;
                    quotedExpression = is7th ? `"${char.name}"${targetValue}` : `"${char.name}×5"${targetValue}`;
                } else {
                    // Standard CoC: Roll STAT-1D20
                    quotedExpression = `"${char.name}"${parsedValue}-1D20`;
                }

                const result = await rollDiceOnServer(quotedExpression);
                result.expression = quotedExpression;

                // Don't show notification here - it will show automatically via showDiceRollPopup
                // when the roll comes back through the polling system

                // Highlight field
                field.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => {
                    field.style.background = '';
                }, 300);
            });
        }
    });

    // Mark listeners as attached (use window. prefix so system-selection.js can reset)
    window.characteristicRollListenersAttached = true;
}

// Add double-click roll handlers for monster sheet fields
function addMonsterSheetRolls() {
    // Prevent duplicate listener attachment
    if (window.monsterRollListenersAttached) {
        return;
    }

    // 1. Monster Characteristics (STR, CON, SIZ, INT, POW, DEX, EDU)
    const monsterStats = [
        { id: 'monster_str', name: 'STR' },
        { id: 'monster_con', name: 'CON' },
        { id: 'monster_siz', name: 'SIZ' },
        { id: 'monster_int', name: 'INT' },
        { id: 'monster_pow', name: 'POW' },
        { id: 'monster_dex', name: 'DEX' },
        { id: 'monster_edu', name: 'EDU' }
    ];

    monsterStats.forEach(stat => {
        const field = document.getElementById(stat.id);
        if (field) {
            field.title = `Monster ${stat.name} - Double-click to roll`;
            field.style.cursor = 'pointer';

            field.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();
                const charValue = field.value.trim();
                let parsedValue;

                if (!charValue) {
                    alert(`Enter a ${stat.name} value first`);
                    return;
                }

                if (/[+\-*/]/.test(charValue)) {
                    try {
                        parsedValue = Math.round(eval(charValue));
                    } catch (e) {
                        alert('Invalid expression');
                        return;
                    }
                } else {
                    parsedValue = parseInt(charValue);
                }

                if (isNaN(parsedValue)) {
                    alert('Invalid value');
                    return;
                }

                // Roll using quoted format: "StatName"Value
                const quotedExpression = `"${stat.name}"${parsedValue}`;
                await rollDiceOnServer(quotedExpression);

                // Highlight field
                field.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => field.style.background = '', 300);
            });
        }
    });

    // 2. Monster Weapons (Name, Attack%, Parry%, Damage)
    for (let i = 1; i <= 3; i++) {
        const attackField = document.getElementById(`monster_weapon${i}_attack`);
        const parryField = document.getElementById(`monster_weapon${i}_parry`);
        const damageField = document.getElementById(`monster_weapon${i}_damage`);
        const nameField = document.getElementById(`monster_weapon${i}_name`);

        // Get monster weapon name for tooltips
        const monsterWeaponName = nameField?.value || `Monster Weapon ${i}`;

        // Attack
        if (attackField) {
            attackField.title = `${monsterWeaponName} - Double-click to roll attack`;
            attackField.style.cursor = 'pointer';
            attackField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();
                const attackValue = this.value.trim();
                const weaponName = nameField?.value || `Weapon ${i}`;

                if (!attackValue) return;

                let finalValue;
                try {
                    finalValue = /[+\-*/]/.test(attackValue) ? Math.round(eval(attackValue)) : parseInt(attackValue);
                } catch (e) { return; }

                if (isNaN(finalValue)) return;

                await rollDiceOnServer(`"${weaponName}"${finalValue}`);

                this.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => this.style.background = '', 300);
            });
        }

        // Parry
        if (parryField) {
            parryField.title = `${monsterWeaponName} - Double-click to roll parry`;
            parryField.style.cursor = 'pointer';
            parryField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();
                const parryValue = this.value.trim();
                const weaponName = nameField?.value || `Weapon ${i}`;

                if (!parryValue) return;

                let finalValue;
                try {
                    finalValue = /[+\-*/]/.test(parryValue) ? Math.round(eval(parryValue)) : parseInt(parryValue);
                } catch (e) { return; }

                if (isNaN(finalValue)) return;

                await rollDiceOnServer(`"${weaponName} Parry"${finalValue}`);

                this.style.background = 'rgba(76, 175, 80, 0.3)';
                setTimeout(() => this.style.background = '', 300);
            });
        }

        // Damage
        if (damageField) {
            damageField.title = `${monsterWeaponName} - Double-click to roll damage`;
            damageField.style.cursor = 'pointer';
            damageField.addEventListener('dblclick', async function (e) {
                e.preventDefault();
                showRollDetectedCursor();
                const damageExpression = this.value.trim();
                const weaponName = nameField?.value || `Weapon ${i}`;

                if (!damageExpression) return;

                // Normalize dice notation (D6 -> 1D6)
                let normalizedDamage = damageExpression.replace(/(^|[+\-*/\(\)\s])D(\d+)/gi, '$11D$2');

                await rollDiceOnServer(`"${weaponName} Damage"${normalizedDamage}`);

                this.style.background = 'rgba(255, 152, 0, 0.3)';
                setTimeout(() => this.style.background = '', 500);
            });
        }
    }

    window.monsterRollListenersAttached = true;
}

// Show stat roll notification (similar to skill roll)
function showStatRollNotification(statName, result, fieldElement) {
    const parsed = parseServerResponse(result.serverResponse);

    let message = '';
    let emoji = '';
    let bgColor = '#4CAF50';
    let textColor = 'white';

    if (parsed && parsed.result) {
        const roll = parsed.diceRolls.split('|')[0].split(':')[1] || '?';
        const rawResultText = parsed.result;
        const resultText = String(rawResultText || '')
            .replace(/Impail!/gi, '')
            .replace(/Fummel!/gi, '')
            .trim() || rawResultText;
        const isTechnicalError = isRollTechnicalError(resultText);

        // Parse result
        const resultNumber = parseFloat(resultText);
        const isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;
        const houseRulesForCrit = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        const enableCritFumble = houseRulesForCrit.enableCritFumble === true;
        let actualRoll = parseInt(roll, 10);
        if (roll === '00' || roll === '0') {
            actualRoll = 100;
        }
        let targetValue = null;
        if (parsed.expression) {
            const targetMatch = parsed.expression.match(/"[^"]+"\s*([+-]?\d+)/);
            if (targetMatch) {
                targetValue = parseInt(targetMatch[1], 10);
            }
        }
        const localCritical = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(targetValue) &&
            targetValue > 0 &&
            actualRoll <= (targetValue / 10) &&
            !isNegativeResult;
        const localFumble = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(targetValue) &&
            targetValue > 0 &&
            (actualRoll === 100 ||
                (actualRoll === 96 && targetValue <= 15) ||
                (actualRoll === 97 && targetValue <= 35) ||
                (actualRoll === 98 && targetValue <= 55) ||
                (actualRoll === 99 && targetValue <= 75));
        const localAlwaysFail = enableCritFumble &&
            Number.isFinite(actualRoll) &&
            Number.isFinite(targetValue) &&
            targetValue > 75 &&
            actualRoll === 99;
        const hasCriticalResult = enableCritFumble && (/Impail!/i.test(rawResultText || '') || localCritical);
        const hasFumbleResult = enableCritFumble && (/Fummel!/i.test(rawResultText || '') || localFumble);

        // Determine emoji based on result
        let displayResult = resultText;
        if (isTechnicalError) {
            emoji = '⚠️';
            bgColor = '#ff9800';
            textColor = 'black';
            displayResult = resultText || 'Syntax error';
        } else if (hasCriticalResult) {
            emoji = '🎯💥';
            bgColor = '#FFD700'; // Gold
            textColor = 'black';
            displayResult = `${resultText} CRIT`.trim();
        } else if (hasFumbleResult) {
            emoji = '💀🔥';
            bgColor = '#000000'; // Black
            displayResult = `${resultText} FUMBLE`.trim();
        } else if (localAlwaysFail || isNegativeResult || resultText.toLowerCase().includes('fail')) {
            emoji = '❌';
            bgColor = '#f44336';
            if (localAlwaysFail && !/fail|miss|uansett/i.test(displayResult)) {
                displayResult = `${displayResult} FAILED ANYWAY`.trim();
            }
        } else {
            emoji = '✅';
            bgColor = '#4CAF50';
        }

        message = `${emoji} ${statName}: Rolled ${roll}, Result: ${displayResult}`;
    } else if (result.error) {
        emoji = '⚠️';
        message = `${emoji} ${statName}: Error - ${result.error}`;
        bgColor = '#f44336';
    } else {
        emoji = '🎲';
        message = `${emoji} ${statName}: Roll sent to server`;
        bgColor = '#2196F3';
    }

    // Skip pending/timeout messages entirely - the actual result will come via polling and show as popup
    const isPendingMessage = result.isPending ||
        message.includes('Roll sent to server') ||
        message.includes('Roll sent:') ||
        (result.serverResponse && (
            result.serverResponse.includes('Result fetch timed out') ||
            result.serverResponse.includes('Result will appear shortly')
        ));

    if (isPendingMessage) {
        return; // Don't show popup for pending messages - wait for actual result
    }

    // Calculate position based on existing notifications
    let topPosition = NOTIFICATION_START_TOP;
    notificationStack.forEach(notif => {
        if (notif && document.body.contains(notif)) {
            topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
        }
    });

    // Create notification element
    const notification = document.createElement('div');
    notification.className = 'skill-roll-notification';
    notification.style.cssText = `
        position: fixed;
        top: ${topPosition}px;
        right: 20px;
        background: ${bgColor};
        color: ${textColor};
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 10000;
        font-size: 14px;
        font-weight: 500;
        max-width: 400px;
        animation: slideIn 0.3s ease;
        transition: top 0.3s ease;
    `;
    notification.textContent = message;

    document.body.appendChild(notification);
    notificationStack.push(notification);

    // Function to reposition all notifications
    function repositionNotifications() {
        let currentTop = NOTIFICATION_START_TOP;
        notificationStack = notificationStack.filter(notif => document.body.contains(notif));
        notificationStack.forEach(notif => {
            notif.style.top = `${currentTop}px`;
            currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
        });
    }

    // Remove after 8 seconds
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            if (document.body.contains(notification)) {
                document.body.removeChild(notification);
                notificationStack = notificationStack.filter(n => n !== notification);
                repositionNotifications();
            }
        }, 300);
    }, 8000);

    // Also add to dice roller log for reference
    const html = formatDiceResult(result);

    // Extract timestamp from server response if available
    let timestamp = null;
    if (result.serverResponse && !result.isLocal) {
        const parsed = parseServerResponse(result.serverResponse);
        if (parsed && parsed.timestamp) {
            timestamp = parsed.timestamp;
        }
    }

    addDiceResult(html, timestamp);
}
function getAllCharacters() {
    const stored = appStorage.getItem(CHARACTERS_KEY);
    return stored ? JSON.parse(stored) : [];
}

// Save all characters to storage
function saveAllCharacters(characters) {
    appStorage.setItem(CHARACTERS_KEY, JSON.stringify(characters));
}

// Get current character ID
function getCurrentCharacterID() {
    return appStorage.getItem(CURRENT_CHARACTER_ID_KEY) || null;
}

// Set current character ID
function setCurrentCharacterID(id) {
    if (id) {
        appStorage.setItem(CURRENT_CHARACTER_ID_KEY, id);
    } else {
        appStorage.removeItem(CURRENT_CHARACTER_ID_KEY);
    }
}

// Generate unique ID for character
function generateCharacterID() {
    return 'char_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

// Get character name from form data
function getCharacterNameFromForm() {
    const nameField = document.getElementById('name');
    return nameField && nameField.value ? nameField.value : 'Unnamed Character';
}

// Generate a unique character name
// Check if monster sheet is in foreground (visible and has highest z-index)
function isMonsterSheetActive() {
    const monsterSheet = document.getElementById('sheetContainerMonster');
    if (!monsterSheet) return false;

    const style = window.getComputedStyle(monsterSheet);
    // Must be visible
    if (style.display === 'none') return false;

    // Check if it has the highest z-index among all sheet containers
    const allSheets = [
        document.getElementById('sheetContainerFront'),
        document.getElementById('sheetContainerBack'),
        document.getElementById('sheetContainerMonster')
    ].filter(sheet => sheet && window.getComputedStyle(sheet).display !== 'none');

    if (allSheets.length === 0) return false;

    // Find the sheet with highest z-index
    let highestZIndex = -1;
    let topSheet = null;
    allSheets.forEach(sheet => {
        const zIndex = parseInt(window.getComputedStyle(sheet).zIndex) || 0;
        if (zIndex > highestZIndex) {
            highestZIndex = zIndex;
            topSheet = sheet;
        }
    });

    return topSheet === monsterSheet;
}

// Generate a unique monster name (Invented Mythos-sounding names)
function generateUniqueMonsterName() {
    const characters = getAllCharacters();
    const existingNames = characters.map(c => c.name.toLowerCase());

    // Invented Cthulhu Mythos-sounding names for first 4 monsters (no apostrophes for dice roller compatibility)
    const mythosNames = [
        "Zhargath",
        "Nyarlthuul",
        "Yogthraxis",
        "Xothmora"
    ];

    for (const name of mythosNames) {
        if (!existingNames.includes(name.toLowerCase())) {
            return name;
        }
    }

    // Fall back to Monster01, Monster02, etc.
    let counter = 1;
    while (existingNames.includes(`monster${counter.toString().padStart(2, '0')}`)) {
        counter++;
    }
    return `Monster${counter.toString().padStart(2, '0')}`;
}

// Update menu button text based on active sheet type
function updateNewCharacterMenuText() {
    const newCharacterBtn = document.getElementById('newCharacterBtn');
    const deleteCharacterBtn = document.getElementById('deleteCharacterBtn');
    const clearBtn = document.getElementById('clearBtn');

    const isMonster = isMonsterSheetActive();

    if (newCharacterBtn) {
        if (isMonster) {
            newCharacterBtn.innerHTML = '📄 New Monster';
        } else {
            newCharacterBtn.innerHTML = '📄 New Character';
        }
    }

    if (deleteCharacterBtn) {
        if (isMonster) {
            deleteCharacterBtn.innerHTML = '🗑️ Delete Monster<span class="menu-shortcut">F8</span>';
        } else {
            deleteCharacterBtn.innerHTML = '🗑️ Delete Character<span class="menu-shortcut">F8</span>';
        }
    }

    if (clearBtn) {
        if (isMonster) {
            clearBtn.innerHTML = '🗑️ Clear Current Monster<span class="menu-shortcut">Ctrl+Shift+X</span>';
        } else {
            clearBtn.innerHTML = '🗑️ Clear Current Character<span class="menu-shortcut">Ctrl+Shift+X</span>';
        }
    }
}

function generateUniqueCharacterName() {
    const characters = getAllCharacters();
    // Check both c.name (list display) and c.data.name (form field) for duplicates
    const existingNames = new Set();
    characters.forEach(c => {
        if (c.name) existingNames.add(c.name.toLowerCase());
        if (c.data && c.data.name) existingNames.add(c.data.name.toLowerCase());
    });

    // Try John Doe first
    if (!existingNames.has('john doe')) {
        return 'John Doe';
    }

    // Try Jane Doe next
    if (!existingNames.has('jane doe')) {
        return 'Jane Doe';
    }

    // Fall back to Noname 01, 02, etc.
    let counter = 1;
    while (existingNames.has(`noname ${counter.toString().padStart(2, '0')}`)) {
        counter++;
    }
    return `Noname ${counter.toString().padStart(2, '0')}`;
}

// Create new character
function createNewCharacter() {
    // Get current form data before creating new
    const currentID = getCurrentCharacterID();
    if (currentID) {
        // Save current character first
        saveCurrentCharacter();
    }

    // Check if monster sheet is active and use appropriate naming
    const isMonster = isMonsterSheetActive();
    const uniqueName = isMonster ? generateUniqueMonsterName() : generateUniqueCharacterName();
    const sheetType = isMonster ? 'monster' : 'character';

    const newChar = {
        id: generateCharacterID(),
        name: uniqueName,
        created: Date.now(),
        lastModified: Date.now(),
        data: {
            _sheetType: sheetType  // Store sheet type with character data
        },
        portrait: null,
        sheetType: sheetType,  // Also store at character level
        system: getSelectedSystem()  // Save current system with new character
    };

    // Set the correct name field based on sheet type
    if (isMonster) {
        newChar.data.monster_type = uniqueName;  // Monster sheet uses monster_type field
    } else {
        newChar.data.name = uniqueName;  // Character sheet uses name field
    }

    // Add to characters list
    const characters = getAllCharacters();
    characters.push(newChar);
    saveAllCharacters(characters);

    // IMPORTANT: Set the global sheet type BEFORE clearing/loading fields
    switchSheetType(sheetType);

    // If creating a monster, ensure monster sheet is visible and in front
    if (isMonster) {
        const monsterSheet = document.getElementById('sheetContainerMonster');
        if (monsterSheet) {
            monsterSheet.style.display = '';
            bringToFront(monsterSheet);
        }
    } else {
        // If creating a character, ensure character sheet front is visible and in front
        const charSheet = document.getElementById('sheetContainerFront');
        if (charSheet) {
            charSheet.style.display = '';
            bringToFront(charSheet);
        }
    }

    // Clear all fields first, then load the new character
    clearAllFields();

    // Set as current and load it
    setCurrentCharacterID(newChar.id);
    loadCharacter(newChar.id);

    // Force save the loaded character to ensure name is in storage
    setTimeout(() => {
        saveCurrentCharacter();
        updateCharacterSelect();
        // Update menu text after save
        updateNewCharacterMenuText();

        // For 1990s system, forcefully clear all skill fields to combat browser autocomplete
        // This runs after the sheet is fully loaded and any browser autocomplete has fired
        if (getSelectedSystem() === 'coc-1990s') {
            setTimeout(() => {
                const skillFields = document.querySelectorAll('input[id^="skill_"]');
                skillFields.forEach(field => {
                    // Only clear if it's a value field (not a name field like skill_custom0_name)
                    if (!field.id.includes('_name') && !field.id.includes('_type')) {
                        field.value = '';
                    }
                });
                // Save the cleared state
                saveCurrentCharacter();
            }, 50);
        }
    }, 100);

    const entityType = isMonster ? 'monster' : 'character';
    showCustomAlert(`New ${entityType} created!`, {
        title: entityType === 'monster' ? 'New Monster' : 'New Character',
        type: 'success',
        icon: '✨'
    });
}

// Save current character
function saveCurrentCharacter() {
    const currentID = getCurrentCharacterID();
    if (!currentID) {
        // No current character - migrate legacy data if exists
        migrateLegacyCharacter();
        return;
    }

    const characters = getAllCharacters();
    const charIndex = characters.findIndex(c => c.id === currentID);

    if (charIndex === -1) {
        return;
    }

    // Get current form data
    const data = getAllFields();
    const portraitData = appStorage.getItem(PORTRAIT_KEY);

    // Determine name based on sheet type
    let characterName;
    if (data._sheetType === 'monster') {
        // For monsters, get name from monster_type field
        const monsterTypeField = document.getElementById('monster_type');
        characterName = monsterTypeField && monsterTypeField.value ? monsterTypeField.value : 'Unnamed Monster';
    } else {
        // For characters, get name from name field
        characterName = getCharacterNameFromForm();
    }

    // Update character
    characters[charIndex].data = data;
    // Store portrait in per-char key, clear from character object
    if (window.setCharPortrait) window.setCharPortrait(characters[charIndex].id, portraitData);
    characters[charIndex].portrait = null;
    characters[charIndex].name = characterName;
    characters[charIndex].lastModified = Date.now();
    characters[charIndex].system = getSelectedSystem(); // Save current system

    saveAllCharacters(characters);
}

// Load character by ID
async function loadCharacter(id) {
    // BLOCK if wizard is open to prevent overwriting wizard data
    if (wizardState.isOpen) {
        return;
    }

    const characters = getAllCharacters();
    const character = characters.find(c => c.id === id);

    if (!character) {
        alert('Character not found');
        return;
    }

    // Set loading flag to prevent auto-save during field population
    window.isLoadingCharacter = true;

    try {
        // Only restore system if NOT in the middle of a system switch
        // (selectSystem sets this flag before calling loadCharacter)
        if (character.system && !window.isSystemSwitching) {
            setSelectedSystem(character.system);
            // AWAIT to ensure dynamic sheets are loaded before populating fields
            await initializeSystem(character.system);

            // For systems with dynamic sheet loading, add a brief delay
            // to ensure DOM is fully settled after innerHTML replacement
            const dynamicSystems = ['coc-1990s', 'coc-7e-1920', 'coc-7e-modern', 'cthulhu-now', 'coc-4e'];
            if (dynamicSystems.includes(character.system)) {
                // Wait for multiple animation frames to ensure DOM is fully ready
                await new Promise(resolve => setTimeout(resolve, 300));

                // Safety check: ensure Name field is present (sheet loaded) before setting fields
                let attempts = 0;
                while (!document.getElementById('name') && attempts < 15) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    attempts++;
                }
            }
        }
        // If isSystemSwitching is true, we skip system restore - selectSystem already set it up

        // Set fields
        setAllFields(character.data);

        // Set portrait — check per-char key first, fall back to legacy embedded portrait
        {
            const _tiPortrait = window.resolveCharPortrait ? window.resolveCharPortrait(character) : character.portrait;
            if (_tiPortrait) {
                // Lazy-migrate: move legacy embedded portrait to per-char key
                if (!window.getCharPortrait || !window.getCharPortrait(character.id)) {
                    if (window.setCharPortrait) window.setCharPortrait(character.id, _tiPortrait);
                    character.portrait = null;
                }
                appStorage.setItem(PORTRAIT_KEY, _tiPortrait);
                loadPortraitFromData(_tiPortrait);
            } else {
                appStorage.removeItem(PORTRAIT_KEY);
                clearPortrait();
            }
        }

        // Update Magic Points and Hit Points visibility based on new character's stats
        updateMagicPointVisibility();
        updateHitPointVisibility();
        updateSanityPointVisibility();

        // Force update maxSan1990s for 1990s system
        if (document.body.classList.contains('system-coc-1990s')) {
            const cmField = document.getElementById('skill_cthulhuMythos');
            const maxSan1990sField = document.getElementById('maxSan1990s');
            if (maxSan1990sField) {
                const cmValue = parseInt(cmField?.value) || 0;
                maxSan1990sField.value = 99 - cmValue;
            }

            // Initialize fixed weapons for 1990s (Fist/Punch, Head Butt, Kick, Grapple)
            // Must be called AFTER setAllFields to fill any empty weapon fields with defaults
            if (typeof window.initializeFixedWeapons1990s === 'function') {
                window.initializeFixedWeapons1990s();
            }
        }

        // Sync sanity checkboxes to match loaded san value
        // IMPORTANT: Skip for 7e systems where sanity checkboxes are independent from SAN field
        // In 7e, sanity_ checkboxes were already restored by setAllFields() from saved data
        const is7eCharacter = character.system && character.system.startsWith('coc-7e');
        if (!is7eCharacter) {
            const sanField = document.getElementById('san');
            if (sanField) {
                const sanVal = parseInt(sanField.value) || 0;
                if (typeof window.updateSanCheckboxes === 'function') {
                    window.updateSanCheckboxes(sanVal);
                } else if (typeof updateSanCheckboxes === 'function') {
                    updateSanCheckboxes(sanVal);
                }
            }
        }

        // Sync luck checkboxes to match loaded luck value (7e)
        const luckField = document.getElementById('luck');
        if (luckField) {
            const luckVal = parseInt(luckField.value) || 0;
            if (typeof window.updateLuckCheckboxes === 'function') {
                window.updateLuckCheckboxes(luckVal);
            }
        }

        // Initialize undo system for newly loaded character
        currentUndoState = getAllFields();
        undoStack = [];
        redoStack = [];

        // Set as current
        setCurrentCharacterID(id);

        // Update select dropdown
        const select = document.getElementById('characterSelect');
        if (select) {
            select.value = id;
        }

        // Refresh derived skill breakdowns (e.g., half/fifth) after loading a character
        update7eSkillBreakdowns();

        // Load roll history and restart polling with the new character name.
        // loadRollHistory handles both history fetch AND polling restart.
        if (typeof window.loadRollHistory === 'function') {
            setTimeout(() => {
                window.loadRollHistory();
            }, 0);
        }

        // For players: sync sheet to keeper
        if (typeof window.isKeeperMode === 'function' && !window.isKeeperMode()) {
            const nameField = document.getElementById('name');
            const hasName = nameField && nameField.value && nameField.value.trim().length > 0;
            if (hasName && typeof window.forceInitialSheetSync === 'function') {
                setTimeout(() => {
                    window.forceInitialSheetSync('SL');
                }, 500);
            }
        }
    } catch (error) {
        // Error loading character - handled silently
    } finally {
        // ALWAYS reset loading flag, even if an error occurred
        window.isLoadingCharacter = false;
    }
}

// Delete character
async function deleteCurrentCharacter() {
    const currentID = getCurrentCharacterID();
    if (!currentID) {
        const entityType = isMonsterSheetActive() ? 'monster' : 'character';
        await showCustomAlert(`No ${entityType} selected`, {
            title: 'No Selection',
            type: 'warning',
            icon: '⚠️'
        });
        return;
    }

    const characters = getAllCharacters();
    const character = characters.find(c => c.id === currentID);

    if (!character) {
        const entityType = isMonsterSheetActive() ? 'monster' : 'character';
        await showCustomAlert(`${entityType.charAt(0).toUpperCase() + entityType.slice(1)} not found`, {
            title: 'Not Found',
            type: 'warning',
            icon: '⚠️'
        });
        return;
    }

    // Determine if this is a monster or character
    const isMonster = character.data && character.data._sheetType === 'monster';
    const entityType = isMonster ? 'monster' : 'character';

    const confirmed = await showCustomConfirm(
        `Delete ${entityType} "${character.name}"?\n\nThis cannot be undone.`,
        {
            title: `Delete ${entityType.charAt(0).toUpperCase() + entityType.slice(1)}`,
            type: 'danger',
            icon: '🗑️',
            confirmText: 'Delete',
            cancelText: 'Cancel',
            confirmDanger: true
        }
    );
    if (!confirmed) {
        return;
    }

    // Remove from list
    const filtered = characters.filter(c => c.id !== currentID);
    saveAllCharacters(filtered);

    // Block auto-saves during the delete/switch transition so a stale save
    // doesn't recreate a ghost character via migrateLegacyCharacter.
    window.isLoadingCharacter = true;

    // Handle loading next entity based on type
    if (isMonster) {
        // For monsters: check if any monsters remain
        const remainingMonsters = filtered.filter(c => c.data && c.data._sheetType === 'monster');

        if (remainingMonsters.length > 0) {
            setCurrentCharacterID(remainingMonsters[0].id);
            updateCharacterSelect();
            loadCharacter(remainingMonsters[0].id);
        } else {
            // No monsters left - create a new blank one with next available name
            const uniqueName = generateUniqueMonsterName();
            const newMonster = {
                id: generateCharacterID(),
                name: uniqueName,
                created: Date.now(),
                lastModified: Date.now(),
                data: {
                    _sheetType: 'monster',
                    monster_type: uniqueName
                },
                portrait: null,
                sheetType: 'monster',
                system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
            };

            filtered.push(newMonster);
            saveAllCharacters(filtered);

            setCurrentCharacterID(newMonster.id);
            updateCharacterSelect();
            switchSheetType('monster');
            clearAllFields();
            loadCharacter(newMonster.id);
        }
    } else {
        // For characters: load next character for the current system, or clear if none remain
        const currentSystem = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;
        const normalizedSystem = typeof normalizeSystemId === 'function' && currentSystem
            ? normalizeSystemId(currentSystem) : currentSystem;
        const systemChars = filtered.filter(c => {
            const cSys = typeof normalizeSystemId === 'function' ? normalizeSystemId(c.system) : c.system;
            return cSys === normalizedSystem;
        });

        if (systemChars.length > 0) {
            setCurrentCharacterID(systemChars[0].id);
            updateCharacterSelect();
            loadCharacter(systemChars[0].id);
        } else {
            // No characters left for this system — clear form and portrait
            setCurrentCharacterID(null);
            updateCharacterSelect();
            clearAllFields();
            if (typeof clearPortrait === 'function') clearPortrait();
            appStorage.removeItem('coc_character_portrait');
            window.isLoadingCharacter = false;
        }
    }
}

// Rename current character
// Helper to check if two systems are compatible (should share characters)
function areSystemsCompatible(system1, system2) {
    if (!system1 || !system2) return true; // No system = compatible with all
    if (system1 === system2) return true;
    // Group 7e systems together (1920s and Modern share characters)
    const is7e1 = system1.startsWith('coc-7e');
    const is7e2 = system2.startsWith('coc-7e');
    if (is7e1 && is7e2) return true;
    // Group 5e systems together (1920s, 1890s, 1990s, Dreamlands, Dark Ages, Roma share characters)
    const is5e1 = system1.startsWith('coc-5e') || system1 === 'coc-1990s';
    const is5e2 = system2.startsWith('coc-5e') || system2 === 'coc-1990s';
    if (is5e1 && is5e2) return true;
    return false;
}

// Update character select dropdown
function updateCharacterSelect() {
    const select = document.getElementById('characterSelect');

    const allCharacters = getAllCharacters();
    const currentID = getCurrentCharacterID();
    const selectedSystem = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;

    // Filter characters by system and name
    const characters = allCharacters.filter(char => {
        // Always show current character
        if (char.id === currentID) return true;
        // Hide unnamed/empty characters
        if (!char.name || char.name.trim() === '' || char.name === 'Unnamed Character') return false;
        // Filter by system: show only characters for compatible systems
        if (selectedSystem && char.system && !areSystemsCompatible(selectedSystem, char.system)) return false;
        return true;
    });

    // Update menu bar select if it exists
    if (select) {
        // Clear existing options except first (New Character)
        select.innerHTML = '<option value="">-- New Character --</option>';

        // Sort alphabetically by name
        characters.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

        // Add character options
        characters.forEach(char => {
            const option = document.createElement('option');
            option.value = char.id;
            option.textContent = char.name;
            if (char.id === currentID) {
                option.selected = true;
            }
            select.appendChild(option);
        });
    }

    // Always update the name field dropdown (in the sheet)
    updateCharacterNameDatalist(characters);
}

// Update the custom dropdown for character name field
function updateCharacterNameDatalist(characters) {
    const dropdownList = document.getElementById('nameDropdownList');
    const dropdownBtn = document.getElementById('nameDropdownBtn');

    if (!dropdownList || !dropdownBtn) return;

    // Clear existing options
    dropdownList.innerHTML = '';

    // Debug: show character count in button title
    dropdownBtn.title = `${characters.length} character(s) available`;

    // Only show dropdown button if there are multiple characters
    if (characters.length > 1) {
        dropdownBtn.style.display = '';  // Let CSS handle display
        dropdownBtn.style.visibility = 'visible';
        dropdownBtn.style.opacity = '1';  // Full opacity when functional

        // Sort characters alphabetically by name
        const sortedCharacters = [...characters].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        );

        // Populate dropdown with character names
        sortedCharacters.forEach(char => {
            const item = document.createElement('div');
            item.className = 'name-dropdown-item';
            item.textContent = char.name;

            // Check if dark mode is active
            const isDarkMode = document.body.classList.contains('dark-mode');
            const borderColor = isDarkMode ? '#555' : '#eee';
            const normalBg = isDarkMode ? '#2a2a2a' : 'white';
            const hoverBg = isDarkMode ? '#333333' : '#f0f0f0';
            const textColor = isDarkMode ? '#e0e0e0' : '#000';

            item.style.cssText = `padding: 5px 10px; cursor: pointer; border-bottom: 1px solid ${borderColor}; color: ${textColor};`;

            // Hover effect
            item.addEventListener('mouseenter', () => {
                item.style.background = hoverBg;
            });
            item.addEventListener('mouseleave', () => {
                item.style.background = normalBg;
            });

            // Click to select character
            item.addEventListener('click', () => {
                if (char.id !== getCurrentCharacterID()) {
                    loadCharacter(char.id);
                    updateCharacterSelect();
                }
                // Hide dropdown
                dropdownList.style.display = 'none';
            });

            dropdownList.appendChild(item);
        });
    } else {
        // Hide button if only 1 character (no need for dropdown)
        // But keep it visible with reduced opacity for debugging
        dropdownBtn.style.opacity = '0.3';
        dropdownBtn.style.visibility = 'visible';
    }
}

function handleCharacterSelectChange() {
    const select = document.getElementById('characterSelect');
    if (!select) return;

    const selectedID = select.value;

    if (!selectedID || selectedID === '') {
        createNewCharacter();
    } else {
        const currentID = getCurrentCharacterID();
        if (currentID && currentID !== selectedID) {
            saveCurrentCharacter();
        }
        loadCharacter(selectedID);
    }
}

// loadCharacterSet functionality is now integrated into loadCharacterFromFile

// Migrate legacy single-character data to multi-character system
function migrateLegacyCharacter() {
    const legacyData = appStorage.getItem(STORAGE_KEY);
    const legacyPortrait = appStorage.getItem(PORTRAIT_KEY);

    if (!legacyData) return;

    try {
        const data = JSON.parse(legacyData);
        const nameField = data.name || 'Migrated Character';

        const character = {
            id: generateCharacterID(),
            name: nameField,
            created: Date.now(),
            lastModified: Date.now(),
            data: data,
            portrait: legacyPortrait,
            system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
        };

        const characters = getAllCharacters();
        characters.push(character);
        saveAllCharacters(characters);
        setCurrentCharacterID(character.id);

    } catch (e) {
    }
}

// Save current character to JSON file
// Filter data to only include monster-specific fields
function filterMonsterData(data) {
    const monsterFields = {};

    // Include monster stats
    const monsterStats = ['monster_str', 'monster_con', 'monster_siz', 'monster_int',
        'monster_pow', 'monster_dex', 'monster_hp_stat', 'monster_edu'];
    monsterStats.forEach(field => {
        if (data[field] !== undefined) {
            monsterFields[field] = data[field];
        }
    });

    // Include monster move values
    const moveFields = ['monster_move', 'monster_move2', 'monster_move3'];
    moveFields.forEach(field => {
        if (data[field] !== undefined) {
            monsterFields[field] = data[field];
        }
    });

    // Include monster spells/equipment (9 lines)
    for (let i = 1; i <= 9; i++) {
        const field = `monster_spell${i}`;
        if (data[field] !== undefined) {
            monsterFields[field] = data[field];
        }
    }

    // Include monster type, SAN loss, and armor
    const basicFields = ['monster_type', 'monster_san_loss', 'monster_armor'];
    basicFields.forEach(field => {
        if (data[field] !== undefined) {
            monsterFields[field] = data[field];
        }
    });

    // Include monster weapons (3 weapons with 5 fields each)
    for (let i = 1; i <= 3; i++) {
        const weaponFields = ['name', 'attack', 'parry', 'damage', 'hp'];
        weaponFields.forEach(field => {
            const fullField = `monster_weapon${i}_${field}`;
            if (data[fullField] !== undefined) {
                monsterFields[fullField] = data[fullField];
            }
        });
    }

    // Find highest checked Magic Points checkbox (1-35)
    let highestMP = 0;
    for (let i = 35; i >= 1; i--) {
        const field = `monster_mp_${i}`;
        if (data[field] === true) {
            highestMP = i;
            break;
        }
    }
    if (highestMP > 0) {
        monsterFields.monster_mp_current = highestMP;
    }

    // Find highest checked Hit Points checkbox (1-149)
    let highestHP = 0;
    for (let i = 149; i >= 1; i--) {
        const field = `monster_hp_${i}`;
        if (data[field] === true) {
            highestHP = i;
            break;
        }
    }
    if (highestHP > 0) {
        monsterFields.monster_hp_current = highestHP;
    }

    // Include sheet type marker
    monsterFields._sheetType = 'monster';

    return monsterFields;
}

// Remembers last save parameters for quick-save (Save vs Save As)
var _lastSaveState = null;

async function saveCharacterToFile(forceSaveAs) {
    const currentID = getCurrentCharacterID();
    if (!currentID) {
        alert('No character selected');
        return;
    }

    saveCurrentCharacter();

    const characters = getAllCharacters();
    const character = characters.find(c => c.id === currentID);

    if (!character) {
        alert('Character not found');
        return;
    }

    // Determine if this is a monster or character
    const isMonsterChar = character.data._sheetType === 'monster';
    const entityType = isMonsterChar ? 'monster' : 'character';
    const characterName = isMonsterChar ? (character.data.monster_type || 'Monster') : (character.name || 'Character');

    // Quick-save: if not Save As and we have a previous save state, repeat it silently
    if (!forceSaveAs && _lastSaveState) {
        await quickSave(character, characters, isMonsterChar, characterName);
        return;
    }

    // Full Save As flow — ask all the questions
    // First, ask if user wants to save character only or full backup
    const saveOptionsResult = await showSaveOptionsDialog(characterName);
    if (!saveOptionsResult.saveType) {
        return; // User cancelled
    }

    // Ask where to save (download, vfs, or server)
    let saveDest = 'download';
    if (typeof window.showSaveDestinationDialog === 'function') {
        const destResult = await window.showSaveDestinationDialog(characterName);
        if (!destResult.destination) {
            return; // User cancelled
        }
        saveDest = destResult.destination;
    }

    if (saveOptionsResult.saveType === 'all') {
        // Save full backup
        await saveFullBackup(character, characterName, isMonsterChar, saveDest);
        return;
    }

    // Otherwise, proceed with character-only save (existing behavior)
    // Count how many characters of this type exist
    const sameTypeCharacters = characters.filter(c => {
        const isMonster = c.data && c.data._sheetType === 'monster';
        return isMonsterChar ? isMonster : !isMonster;
    });

    // If there's more than one of this type, ask user what to save
    let saveAll = false;
    if (sameTypeCharacters.length > 1) {
        const choice = await showCustomConfirm(
            `Save current ${entityType} only, or save all ${sameTypeCharacters.length} ${entityType}s as a set?`,
            {
                title: 'Save Options',
                type: 'info',
                icon: '💾',
                confirmText: `Save All (${sameTypeCharacters.length})`,
                cancelText: 'Save Current Only'
            }
        );
        saveAll = choice;
    }

    if (saveAll) {
        // Save as character set
        await saveCharacterSetInternal(sameTypeCharacters, isMonsterChar, saveDest);
    } else {
        // Save single character
        await saveSingleCharacter(character, isMonsterChar, saveDest);
    }
}

// Quick-save: repeat the last save without any dialogs
async function quickSave(character, characters, isMonsterChar, characterName) {
    var s = _lastSaveState;
    try {
        if (s.saveType === 'all') {
            await quickSaveFullBackup(character, characterName, isMonsterChar, s);
        } else if (s.saveAll) {
            var sameTypeCharacters = characters.filter(function(c) {
                var isMonster = c.data && c.data._sheetType === 'monster';
                return isMonsterChar ? isMonster : !isMonster;
            });
            await quickSaveCharacterSet(sameTypeCharacters, isMonsterChar, s);
        } else {
            await quickSaveSingle(character, isMonsterChar, s);
        }
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Saved!', '#4CAF50', 'white', 2000);
        }
    } catch (err) {
        alert('Quick save failed: ' + err.message + '\nUse Save As to choose a new location.');
        _lastSaveState = null;
    }
}

async function quickSaveSingle(character, isMonster, s) {
    var exportData;
    if (isMonster) {
        exportData = filterMonsterData(character.data);
    } else {
        exportData = { ...character.data };
    }
    const _qsPortrait = window.resolveCharPortrait ? window.resolveCharPortrait(character) : character.portrait;
    if (_qsPortrait) exportData._portraitImage = _qsPortrait;
    var dataStr = JSON.stringify(exportData, null, 2);

    if (s.destination === 'server' && s.serverPath) {
        await window.silentServerSave(s.serverPath, dataStr, s.compress, { recentApp: 'character' });
    } else if (s.destination === 'vfs' && s.vfsPath) {
        await window.silentVfsSave(s.vfsPath, dataStr, { appId: 'character', mimeType: 'application/json' });
    } else {
        downloadBlob(dataStr, s.downloadFilename || 'character.json');
    }
}

async function quickSaveFullBackup(character, characterName, isMonster, s) {
    var backupData = buildFullBackupData(character, characterName, isMonster);
    var dataStr = JSON.stringify(backupData, null, 2);

    if (s.destination === 'server' && s.serverPath) {
        await window.silentServerSave(s.serverPath, dataStr, s.compress, { recentApp: 'character' });
    } else if (s.destination === 'vfs' && s.vfsPath) {
        await window.silentVfsSave(s.vfsPath, dataStr, { appId: 'character', mimeType: 'application/json' });
    } else {
        downloadBlob(dataStr, s.downloadFilename || 'backup.json');
    }
}

async function quickSaveCharacterSet(filteredCharacters, isMonster, s) {
    var json = buildCharacterSetJson(filteredCharacters, isMonster, s.setName);

    if (s.destination === 'server' && s.serverPath) {
        await window.silentServerSave(s.serverPath, json, s.compress, { recentApp: 'character' });
    } else if (s.destination === 'vfs' && s.vfsPath) {
        await window.silentVfsSave(s.vfsPath, json, { appId: 'character', mimeType: 'application/json' });
    } else {
        downloadBlob(json, s.downloadFilename || 'character_set.json');
    }
}

function downloadBlob(dataStr, filename) {
    var blob = new Blob([dataStr], { type: 'application/json' });
    if (typeof window.saveFileLocally === 'function') {
        window.saveFileLocally(filename, blob);
    } else {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
}

const RECENT_SERVER_DOCUMENTS_STORAGE_KEY = 'coc_recent_server_documents_v1';
const RECENT_SERVER_DOCUMENTS_LIMIT = 20;

function normalizeRecentServerDocumentsList(items) {
    if (!Array.isArray(items)) return [];

    return items
        .filter(item => item && typeof item === 'object' && typeof item.path === 'string' && item.path.trim())
        .map(item => {
            const normalizedPath = String(item.path).replace(/\\/g, '/').replace(/^\/+/, '');
            const fallbackName = normalizedPath.split('/').pop() || normalizedPath;

            return {
                path: normalizedPath,
                fileName: (typeof item.fileName === 'string' && item.fileName.trim()) ? item.fileName.trim() : fallbackName,
                action: item.action === 'save' ? 'save' : 'open',
                app: typeof item.app === 'string' ? item.app : '',
                source: typeof item.source === 'string' ? item.source : '',
                timestamp: Number(item.timestamp) || Date.now()
            };
        })
        .slice(0, RECENT_SERVER_DOCUMENTS_LIMIT);
}

function getRecentServerDocumentsForBackup() {
    try {
        const parsed = JSON.parse(appStorage.getItem(RECENT_SERVER_DOCUMENTS_STORAGE_KEY) || '[]');
        return normalizeRecentServerDocumentsList(parsed);
    } catch (e) {
        return [];
    }
}

function restoreRecentServerDocumentsFromBackup(backupData) {
    const fromTopLevel = backupData && Array.isArray(backupData.recentServerDocuments)
        ? backupData.recentServerDocuments
        : null;
    const fromSettings = backupData && backupData.settings && Array.isArray(backupData.settings.recentServerDocuments)
        ? backupData.settings.recentServerDocuments
        : null;
    const sourceList = fromTopLevel || fromSettings;

    if (!sourceList) return;

    const normalized = normalizeRecentServerDocumentsList(sourceList);
    try {
        appStorage.setItem(RECENT_SERVER_DOCUMENTS_STORAGE_KEY, JSON.stringify(normalized));
    } catch (e) { /* ignore */ }

    try {
        window.dispatchEvent(new CustomEvent('recentDocumentsChanged', {
            detail: { items: normalized }
        }));
    } catch (e) { /* ignore */ }
}

// Build full backup data object (reused by quick-save)
function buildFullBackupData(character) {
    const recentServerDocuments = getRecentServerDocumentsForBackup();

    return {
        _exportType: 'full_backup',
        _exportVersion: 1,
        _exportTimestamp: Date.now(),
        _exportDate: new Date().toISOString(),
        character: {
            id: character.id,
            name: character.name,
            created: character.created,
            lastModified: character.lastModified,
            data: character.data,
            portrait: window.resolveCharPortrait ? window.resolveCharPortrait(character) : character.portrait
        },
        notepad: {
            content: appStorage.getItem('coc_notepad_content') || '',
            currentFile: appStorage.getItem('coc_notepad_filename') || null
        },
        playerHandouts: JSON.parse(appStorage.getItem('coc_player_handouts') || '[]'),
        houseRules: JSON.parse(appStorage.getItem('coc_house_rules') || '{}'),
        recentServerDocuments: recentServerDocuments,
        settings: {
            darkMode: appStorage.getItem('coc_darkMode') || 'false',
            snapToEdge: appStorage.getItem('coc_snapToEdge') || 'true',
            lightDragMode: appStorage.getItem('coc_lightDragMode') || 'false',
            iconSizePreset: appStorage.getItem('coc_icon_size_settings') || 'medium',
            taskbarSettings: JSON.parse(appStorage.getItem('coc_taskbar_settings') || '{}'),
            windowTopSettings: JSON.parse(appStorage.getItem('coc_window_top_settings') || '{}'),
            mousePointerSettings: JSON.parse(appStorage.getItem('coc_mouse_pointer_settings') || '{}'),
            fontSettings: JSON.parse(appStorage.getItem('coc_fontSettings') || '{}'),
            colorSettings: JSON.parse(appStorage.getItem('coc_colorSettings') || '{}'),
            wallpaperSettings: JSON.parse(appStorage.getItem('coc_wallpaper') || '{}'),
            screensaverSettings: JSON.parse(appStorage.getItem('coc_screensaver_settings') || '{}'),
            currentSystem: appStorage.getItem('coc_current_system') || 'coc-4e',
            recentServerDocuments: recentServerDocuments
        },
        windowStates: JSON.parse(appStorage.getItem('coc_window_states') || '{}'),
        connectionSettings: {
            serverUrl: appStorage.getItem('coc_server_url') || '',
            sessionName: appStorage.getItem('coc_session_name') || ''
        }
    };
}

// Build character set JSON (reused by quick-save)
function buildCharacterSetJson(filteredCharacters, isMonster, setName) {
    if (isMonster) {
        var monsterDataArray = filteredCharacters.map(function(char) {
            var exportData = filterMonsterData(char.data);
            var _mPortrait = window.resolveCharPortrait ? window.resolveCharPortrait(char) : char.portrait;
            if (_mPortrait) exportData._portraitImage = _mPortrait;
            return exportData;
        });
        return JSON.stringify(monsterDataArray, null, 2);
    } else {
        var characterSet = {
            setName: setName,
            setType: isMonster ? 'monster' : 'character',
            created: new Date().toISOString(),
            characterCount: filteredCharacters.length,
            characters: filteredCharacters,
            version: '2.1'
        };
        return JSON.stringify(characterSet, null, 2);
    }
}

// Save full backup including character, settings, notepad, handouts, etc.
async function saveFullBackup(character, characterName, isMonster, saveDest) {
    const backupData = buildFullBackupData(character);
    const dataStr = JSON.stringify(backupData, null, 2);
    const prefix = isMonster ? 'monster_backup_' : 'coc_backup_';
    const filename = prefix + characterName.replace(/\s+/g, '_') + '.json';

    if (saveDest === 'server' && typeof window.showServerSaveDialog === 'function') {
        const result = await window.showServerSaveDialog(filename, dataStr, { recentApp: 'character' });
        if (result.saved) {
            _lastSaveState = { saveType: 'all', destination: 'server', serverPath: result.path, compress: result.path.endsWith('.br') };
            if (window.showExperienceNotification) {
                window.showExperienceNotification('Full backup saved to server!', '#4CAF50', 'white', 3000);
            }
        }
        return;
    }

    if (saveDest === 'vfs' && typeof window.showVfsSaveDialog === 'function') {
        const vfsResult = await window.showVfsSaveDialog(filename, dataStr, { recentApp: 'character', mimeType: 'application/json' });
        if (vfsResult.saved) {
            _lastSaveState = { saveType: 'all', destination: 'vfs', vfsPath: vfsResult.path };
            if (window.showExperienceNotification) {
                window.showExperienceNotification('Full backup saved to local FS!', '#4CAF50', 'white', 3000);
            }
        }
        return;
    }

    const downloadFilename = prefix + characterName.replace(/\s+/g, '_') + '_' + Date.now() + '.json';
    downloadBlob(dataStr, downloadFilename);
    _lastSaveState = { saveType: 'all', destination: 'download', downloadFilename: downloadFilename };

    if (window.showExperienceNotification) {
        window.showExperienceNotification('Full backup saved!', '#4CAF50', 'white', 3000);
    }
}

// Internal function to save a single character
async function saveSingleCharacter(character, isMonster, saveDest) {
    let exportData;
    if (isMonster) {
        exportData = filterMonsterData(character.data);
    } else {
        exportData = { ...character.data };
    }

    const _ssPortrait = window.resolveCharPortrait ? window.resolveCharPortrait(character) : character.portrait;
    if (_ssPortrait) {
        exportData._portraitImage = _ssPortrait;
    }

    const name = isMonster ? (exportData.monster_type || 'Monster') : (character.name || 'Character');
    const dataStr = JSON.stringify(exportData, null, 2);
    const prefix = isMonster ? 'monster_' : 'coc_';
    const filename = prefix + name.replace(/\s+/g, '_') + '.json';

    if (saveDest === 'server' && typeof window.showServerSaveDialog === 'function') {
        const result = await window.showServerSaveDialog(filename, dataStr, { recentApp: 'character' });
        if (result.saved) {
            _lastSaveState = { saveType: 'single', saveAll: false, destination: 'server', serverPath: result.path, compress: result.path.endsWith('.br') };
        }
        return;
    }

    if (saveDest === 'vfs' && typeof window.showVfsSaveDialog === 'function') {
        const vfsResult = await window.showVfsSaveDialog(filename, dataStr, { recentApp: 'character', mimeType: 'application/json' });
        if (vfsResult.saved) {
            _lastSaveState = { saveType: 'single', saveAll: false, destination: 'vfs', vfsPath: vfsResult.path };
        }
        return;
    }

    const downloadFilename = prefix + name.replace(/\s+/g, '_') + '_' + Date.now() + '.json';
    downloadBlob(dataStr, downloadFilename);
    _lastSaveState = { saveType: 'single', saveAll: false, destination: 'download', downloadFilename: downloadFilename };
}

// Internal function to save character set (used by merged save)
async function saveCharacterSetInternal(filteredCharacters, isMonster, saveDest) {
    const entityType = isMonster ? 'monster' : 'character';

    // Prompt for set name
    const defaultName = isMonster ? 'My Monster Set' : 'My Campaign';
    const setName = await showCustomPrompt(`Enter a name for this ${entityType} set:`, {
        title: 'Save Set',
        type: 'info',
        icon: '📦',
        defaultValue: defaultName,
        confirmText: 'Save',
        cancelText: 'Cancel'
    });
    if (!setName) return; // User cancelled

    const json = buildCharacterSetJson(filteredCharacters, isMonster, setName);
    const filename = isMonster
        ? `${setName.replace(/[^a-z0-9]/gi, '_')}_monster_set.json`
        : `${setName.replace(/[^a-z0-9]/gi, '_')}_character_set.json`;

    if (saveDest === 'server' && typeof window.showServerSaveDialog === 'function') {
        const result = await window.showServerSaveDialog(filename, json, { recentApp: 'character' });
        if (result.saved) {
            _lastSaveState = { saveType: 'single', saveAll: true, setName: setName, destination: 'server', serverPath: result.path, compress: result.path.endsWith('.br') };
            showCustomAlert(`${entityType.charAt(0).toUpperCase() + entityType.slice(1)} set "${setName}" saved to server!\n\n${filteredCharacters.length} ${entityType}(s) included.`, {
                title: 'Save Complete',
                type: 'success',
                icon: '✅'
            });
        }
        return;
    }

    if (saveDest === 'vfs' && typeof window.showVfsSaveDialog === 'function') {
        const vfsResult = await window.showVfsSaveDialog(filename, json, { recentApp: 'character', mimeType: 'application/json' });
        if (vfsResult.saved) {
            _lastSaveState = { saveType: 'single', saveAll: true, setName: setName, destination: 'vfs', vfsPath: vfsResult.path };
            showCustomAlert(`${entityType.charAt(0).toUpperCase() + entityType.slice(1)} set "${setName}" saved to local FS!\n\n${filteredCharacters.length} ${entityType}(s) included.`, {
                title: 'Save Complete',
                type: 'success',
                icon: '✅'
            });
        }
        return;
    }

    downloadBlob(json, filename);
    _lastSaveState = { saveType: 'single', saveAll: true, setName: setName, destination: 'download', downloadFilename: filename };

    // Show success message
    showCustomAlert(`${entityType.charAt(0).toUpperCase() + entityType.slice(1)} set "${setName}" saved successfully!\n\n${filteredCharacters.length} ${entityType}(s) included.`, {
        title: 'Save Complete',
        type: 'success',
        icon: '✅'
    });
}

// Import character from JSON file as NEW character
// Auto-detects single character, character set, or monster set formats
function loadCharacterFromFile(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    // Function to extract character data array from various formats
    const extractCharacterDataArray = (parsed) => {
        // Detect format: array (monster set), wrapped object (character set), or single character
        if (Array.isArray(parsed)) {
            // Monster set format - array of data objects
            return parsed.map(data => {
                const portrait = data._portraitImage || null;
                const dataCopy = { ...data };
                delete dataCopy._portraitImage;
                return { data: dataCopy, portrait };
            });
        } else if (parsed.characters && Array.isArray(parsed.characters)) {
            // Character set format - extract data from wrapped format
            return parsed.characters.map(c => {
                const data = { ...c.data };
                const portrait = c.portrait || data._portraitImage || null;
                delete data._portraitImage;
                return { data, portrait };
            });
        } else {
            // Single character format
            const portrait = parsed._portraitImage || null;
            const dataCopy = { ...parsed };
            delete dataCopy._portraitImage;
            return [{ data: dataCopy, portrait }];
        }
    };

    // Function to process a single character data object
    const processSingleCharacter = async (charData, index, existingCharacters) => {
        const { data, portrait } = charData;

        // Detect if this is a monster or character
        const isMonster = data._sheetType === 'monster';
        let charName = isMonster ? (data.monster_type || `Imported Monster ${index + 1}`) : (data.name || `Imported Character ${index + 1}`);

        // Check if character/monster with this name already exists
        let existingIndex = existingCharacters.findIndex(c => c.name === charName);

        let characterToAdd;
        let shouldOverwrite = false;

        if (existingIndex !== -1) {
            if (isMonster) {
                // For monsters, automatically generate a unique name instead of asking
                const baseName = charName;
                let counter = 2;
                while (existingCharacters.findIndex(c => c.name === charName) !== -1) {
                    charName = `${baseName} ${counter}`;
                    counter++;
                }
                // Update the monster_type field with the new unique name
                data.monster_type = charName;
                existingIndex = -1; // Treat as new monster with unique name
            } else {
                // For characters, ask user to overwrite or cancel
                const confirmed = await showCustomConfirm(
                    `Character "${charName}" already exists!\n\nDo you want to OVERWRITE the existing character?`,
                    {
                        title: 'Character Exists',
                        type: 'warning',
                        icon: '⚠️',
                        confirmText: 'Overwrite',
                        cancelText: 'Cancel',
                        confirmDanger: true
                    }
                );

                if (!confirmed) {
                    // User cancelled - skip this import
                    return { skipped: true, name: charName };
                }

                // User confirmed - overwrite existing character
                shouldOverwrite = true;
                characterToAdd = {
                    id: existingCharacters[existingIndex].id, // Keep same ID
                    name: charName,
                    created: existingCharacters[existingIndex].created, // Keep original creation date
                    lastModified: Date.now(),
                    data: data,
                    portrait: null, // stored in per-char key below
                    system: existingCharacters[existingIndex].system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
                };
                if (window.setCharPortrait) window.setCharPortrait(characterToAdd.id, portrait);
            }
        }

        if (existingIndex === -1) {
            // New character/monster - create with new ID
            const _newId = generateCharacterID();
            characterToAdd = {
                id: _newId,
                name: charName,
                created: Date.now(),
                lastModified: Date.now(),
                data: data,
                portrait: null, // stored in per-char key below
                system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
            };
            if (window.setCharPortrait) window.setCharPortrait(_newId, portrait);
        }

        return { character: characterToAdd, name: charName, shouldOverwrite: shouldOverwrite, existingIndex: existingIndex };
    };

    // Function to process a single file (may contain one or many characters)
    const processFile = (file, fileIndex) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = async (e) => {
                try {
                    const parsed = JSON.parse(e.target.result);

                    // Check if this is a full backup file
                    if (parsed._exportType === 'full_backup') {
                        const result = await handleFullBackupImport(parsed, file.name);
                        if (result.processed) {
                            // Full backup was processed, resolve with the character result
                            resolve({ results: result.characterResults, isSet: false, setName: null, isFullBackup: true });
                        } else {
                            // User cancelled or chose character-only, process as normal character
                            if (result.cancelled) {
                                resolve({ results: [], isSet: false, setName: null });
                                return;
                            }
                            // Extract character from full backup format for normal processing
                            const charData = parsed.character;
                            const characterDataArray = [{
                                data: charData.data,
                                portrait: charData.portrait
                            }];

                            const existingCharacters = getAllCharacters();
                            const results = [];

                            for (let i = 0; i < characterDataArray.length; i++) {
                                const result = await processSingleCharacter(
                                    characterDataArray[i],
                                    fileIndex * 1000 + i + 1,
                                    existingCharacters
                                );
                                if (!result.skipped) {
                                    results.push(result);
                                    if (!result.shouldOverwrite) {
                                        existingCharacters.push(result.character);
                                    }
                                }
                            }

                            resolve({ results, isSet: false, setName: null });
                        }
                        return;
                    }

                    // Normal file processing (not a full backup)
                    const characterDataArray = extractCharacterDataArray(parsed);

                    // Process each character in the array
                    const existingCharacters = getAllCharacters();
                    const results = [];

                    for (let i = 0; i < characterDataArray.length; i++) {
                        const result = await processSingleCharacter(
                            characterDataArray[i],
                            fileIndex * 1000 + i + 1, // Unique index for naming
                            existingCharacters
                        );
                        if (!result.skipped) {
                            results.push(result);
                            // Add to existing characters list for duplicate checking in same batch
                            if (!result.shouldOverwrite) {
                                existingCharacters.push(result.character);
                            }
                        }
                    }

                    resolve({ results, isSet: characterDataArray.length > 1, setName: parsed.setName || null });
                } catch (err) {
                    reject(err);
                }
            };
            reader.onerror = () => {
                reject(new Error('Failed to read file'));
            };
            reader.readAsText(file);
        });
    };

    // Handle full backup file import
    async function handleFullBackupImport(backupData, fileName) {
        // Show load options dialog
        const loadOptionsResult = await showLoadOptionsDialog(fileName);

        if (!loadOptionsResult.loadType) {
            return { processed: false, cancelled: true };
        }

        if (loadOptionsResult.loadType === 'character') {
            // User wants character only - return to normal processing
            return { processed: false, cancelled: false };
        }

        // User wants full restore
        try {
            // Restore notepad
            if (backupData.notepad) {
                if (backupData.notepad.content) {
                    appStorage.setItem('coc_notepad_content', backupData.notepad.content);
                }
                if (backupData.notepad.currentFile) {
                    appStorage.setItem('coc_notepad_filename', backupData.notepad.currentFile);
                }
                // Update notepad UI if it exists
                const notepadTextarea = document.getElementById('notepadTextarea');
                if (notepadTextarea && backupData.notepad.content) {
                    notepadTextarea.value = backupData.notepad.content;
                }
            }

            // Restore player handouts
            if (backupData.playerHandouts && Array.isArray(backupData.playerHandouts)) {
                appStorage.setItem('coc_player_handouts', JSON.stringify(backupData.playerHandouts));
                if (window.refreshPlayerHandoutsList) {
                    window.refreshPlayerHandoutsList();
                }
            }

            // Restore house rules
            if (backupData.houseRules && typeof backupData.houseRules === 'object') {
                appStorage.setItem('coc_house_rules', JSON.stringify(backupData.houseRules));
            }

            // Restore settings
            if (backupData.settings) {
                const settings = backupData.settings;

                if (settings.darkMode !== undefined) {
                    appStorage.setItem('coc_darkMode', settings.darkMode);
                    // Apply dark mode
                    if (settings.darkMode === 'true') {
                        document.body.classList.add('dark-mode');
                    } else {
                        document.body.classList.remove('dark-mode');
                    }
                }

                if (settings.snapToEdge !== undefined) {
                    appStorage.setItem('coc_snapToEdge', settings.snapToEdge);
                }

                if (settings.lightDragMode !== undefined) {
                    appStorage.setItem('coc_lightDragMode', settings.lightDragMode);
                }

                if (settings.iconSizePreset !== undefined && settings.iconSizePreset !== null) {
                    appStorage.setItem('coc_icon_size_settings', String(settings.iconSizePreset));
                    if (typeof window.applyIconSizePresetFromData === 'function') {
                        window.applyIconSizePresetFromData(settings.iconSizePreset);
                    } else if (typeof window.applyIconSizeSettingsOnLoad === 'function') {
                        window.applyIconSizeSettingsOnLoad();
                    }
                }

                if (settings.taskbarSettings && typeof settings.taskbarSettings === 'object' && Object.keys(settings.taskbarSettings).length > 0) {
                    appStorage.setItem('coc_taskbar_settings', JSON.stringify(settings.taskbarSettings));
                    if (typeof window.applyTaskbarSettingsFromData === 'function') {
                        window.applyTaskbarSettingsFromData(settings.taskbarSettings);
                    } else if (typeof window.applyTaskbarSettingsOnLoad === 'function') {
                        window.applyTaskbarSettingsOnLoad();
                    }
                }

                if (settings.windowTopSettings && typeof settings.windowTopSettings === 'object' && Object.keys(settings.windowTopSettings).length > 0) {
                    appStorage.setItem('coc_window_top_settings', JSON.stringify(settings.windowTopSettings));
                    if (typeof window.applyWindowTopSettingsFromData === 'function') {
                        window.applyWindowTopSettingsFromData(settings.windowTopSettings);
                    } else if (typeof window.applyWindowTopSettingsOnLoad === 'function') {
                        window.applyWindowTopSettingsOnLoad();
                    }
                } else if (settings.taskbarSettings && settings.taskbarSettings.windowTopSize) {
                    const legacyWindowTop = { size: settings.taskbarSettings.windowTopSize };
                    appStorage.setItem('coc_window_top_settings', JSON.stringify(legacyWindowTop));
                    if (typeof window.applyWindowTopSettingsFromData === 'function') {
                        window.applyWindowTopSettingsFromData(legacyWindowTop);
                    }
                }

                if (settings.mousePointerSettings && typeof settings.mousePointerSettings === 'object' && Object.keys(settings.mousePointerSettings).length > 0) {
                    appStorage.setItem('coc_mouse_pointer_settings', JSON.stringify(settings.mousePointerSettings));
                    if (typeof window.applyMousePointerSettingsFromData === 'function') {
                        window.applyMousePointerSettingsFromData(settings.mousePointerSettings);
                    } else if (typeof window.applyMousePointerSettingsOnLoad === 'function') {
                        window.applyMousePointerSettingsOnLoad();
                    }
                }

                if (settings.fontSettings && Object.keys(settings.fontSettings).length > 0) {
                    appStorage.setItem('coc_fontSettings', JSON.stringify(settings.fontSettings));
                    if (window.applyFontSettings) {
                        window.applyFontSettings(settings.fontSettings);
                    }
                }

                if (settings.colorSettings && Object.keys(settings.colorSettings).length > 0) {
                    appStorage.setItem('coc_colorSettings', JSON.stringify(settings.colorSettings));
                    if (window.applyColorSettings) {
                        window.applyColorSettings(settings.colorSettings);
                    }
                }

                if (settings.wallpaperSettings && Object.keys(settings.wallpaperSettings).length > 0) {
                    appStorage.setItem('coc_wallpaper', JSON.stringify(settings.wallpaperSettings));
                    if (window.applyWallpaper) {
                        window.applyWallpaper(settings.wallpaperSettings);
                    }
                }

                if (settings.screensaverSettings && Object.keys(settings.screensaverSettings).length > 0) {
                    appStorage.setItem('coc_screensaver_settings', JSON.stringify(settings.screensaverSettings));
                }

                if (settings.currentSystem) {
                    appStorage.setItem('coc_current_system', settings.currentSystem);
                }
            }

            // Restore window states
            if (backupData.windowStates && Object.keys(backupData.windowStates).length > 0) {
                appStorage.setItem('coc_window_states', JSON.stringify(backupData.windowStates));
            }

            // Restore connection settings (non-sensitive)
            if (backupData.connectionSettings) {
                if (backupData.connectionSettings.serverUrl) {
                    appStorage.setItem('coc_server_url', backupData.connectionSettings.serverUrl);
                }
                if (backupData.connectionSettings.sessionName) {
                    appStorage.setItem('coc_session_name', backupData.connectionSettings.sessionName);
                }
            }
            restoreRecentServerDocumentsFromBackup(backupData);

            // Now process the character
            const charData = backupData.character;
            const existingCharacters = getAllCharacters();

            const isMonster = charData.data._sheetType === 'monster';
            let charName = isMonster ? (charData.data.monster_type || 'Imported Monster') : (charData.name || charData.data.name || 'Imported Character');

            // Check for existing character
            let existingIndex = existingCharacters.findIndex(c => c.name === charName);
            let characterToAdd;
            let shouldOverwrite = false;

            if (existingIndex !== -1) {
                const confirmed = await showCustomConfirm(
                    `Character "${charName}" already exists!\n\nDo you want to OVERWRITE the existing character?`,
                    {
                        title: 'Character Exists',
                        type: 'warning',
                        icon: '⚠️',
                        confirmText: 'Overwrite',
                        cancelText: 'Cancel',
                        confirmDanger: true
                    }
                );

                if (!confirmed) {
                    // Still show success for settings restoration
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('📦 Settings restored (character skipped)', '#4CAF50', 'white', 4000);
                    }
                    return { processed: true, characterResults: [] };
                }

                shouldOverwrite = true;
                characterToAdd = {
                    id: existingCharacters[existingIndex].id,
                    name: charName,
                    created: existingCharacters[existingIndex].created,
                    lastModified: Date.now(),
                    data: charData.data,
                    portrait: null, // stored in per-char key below
                    system: charData.system || existingCharacters[existingIndex].system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
                };
                if (window.setCharPortrait) window.setCharPortrait(characterToAdd.id, charData.portrait || null);
            } else {
                const _fbfId = generateCharacterID();
                characterToAdd = {
                    id: _fbfId,
                    name: charName,
                    created: Date.now(),
                    lastModified: Date.now(),
                    data: charData.data,
                    portrait: null, // stored in per-char key below
                    system: charData.system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
                };
                if (window.setCharPortrait) window.setCharPortrait(_fbfId, charData.portrait || null);
            }

            if (window.showExperienceNotification) {
                window.showExperienceNotification('📦 Full backup restored!', '#4CAF50', 'white', 4000);
            }

            return {
                processed: true,
                characterResults: [{
                    character: characterToAdd,
                    name: charName,
                    shouldOverwrite: shouldOverwrite,
                    existingIndex: existingIndex
                }]
            };

        } catch (error) {
            console.error('Error restoring full backup:', error);
            if (window.showExperienceNotification) {
                window.showExperienceNotification('❌ Error restoring backup', '#f44336', 'white', 4000);
            }
            return { processed: false, cancelled: true };
        }
    }

    // Process all files
    const filePromises = Array.from(files).map((file, index) => processFile(file, index));

    Promise.allSettled(filePromises).then((fileResults) => {
        // Collect successfully imported characters from all files
        const importedCharacters = [];
        const characterNames = [];
        const overwrites = [];
        let wasSetImport = false;
        let setName = null;
        let errorCount = 0;

        fileResults.forEach(fileResult => {
            if (fileResult.status === 'fulfilled') {
                const { results, isSet, setName: importedSetName } = fileResult.value;
                if (isSet) {
                    wasSetImport = true;
                    if (importedSetName) setName = importedSetName;
                }
                // Process each character result from this file
                results.forEach(result => {
                    importedCharacters.push(result.character);
                    characterNames.push(result.name);
                    if (result.shouldOverwrite) {
                        overwrites.push({ character: result.character, index: result.existingIndex });
                    }
                });
            } else {
                errorCount++;
            }
        });

        const importedCount = importedCharacters.length;

        // Save all imported characters
        if (importedCount > 0) {
            const characters = getAllCharacters();

            // Handle overwrites first (replace existing characters)
            overwrites.forEach(({ character, index }) => {
                characters[index] = character;
            });

            // Add new characters (not overwrites)
            const newCharacters = importedCharacters.filter(char =>
                !overwrites.some(ow => ow.character.id === char.id)
            );
            characters.push(...newCharacters);

            saveAllCharacters(characters);
            updateCharacterSelect();

            // Load the last imported character/monster
            const lastChar = importedCharacters[importedCharacters.length - 1];
            loadCharacter(lastChar.id);

            // If it's a monster, switch to monster sheet and update dropdown
            if (lastChar.data._sheetType === 'monster') {
                switchSheetType('monster');
                // Show monster sheet
                const monsterSheet = document.getElementById('sheetContainerMonster');
                if (monsterSheet) {
                    monsterSheet.style.display = '';
                }
                // Update monster type dropdown
                if (typeof updateMonsterTypeDropdown === 'function') {
                    updateMonsterTypeDropdown();
                }
            }

            // Send character to keeper if in player mode
            if (!window.isKeeperMode()) {
                const sheetData = getAllFields();
                if (sheetData && Object.keys(sheetData).length > 0) {
                    debouncedSheetSync('SL');
                }
            }
        }

        // Show results
        if (files.length === 1 && !wasSetImport) {
            // Single file with single character
            if (importedCount === 1) {
                const wasOverwrite = overwrites.length > 0;
                const lastChar = importedCharacters[0];
                const entityType = lastChar.data._sheetType === 'monster' ? 'Monster' : 'Character';
                const message = wasOverwrite ?
                    `${entityType} "${characterNames[0]}" overwritten successfully!` :
                    `${entityType} "${characterNames[0]}" imported successfully!`;
                showCustomAlert(message, {
                    title: wasOverwrite ? 'Overwritten' : 'Import Complete',
                    type: 'success',
                    icon: '📂'
                });
            } else if (importedCount === 0 && errorCount === 0) {
                showCustomAlert('Import cancelled.', {
                    title: 'Cancelled',
                    type: 'info',
                    icon: 'ℹ️'
                });
            } else if (errorCount > 0) {
                const error = fileResults[0].reason?.message || 'Unknown error';
                showCustomAlert('Error loading file: ' + error, {
                    title: 'Import Error',
                    type: 'danger',
                    icon: '⚠️'
                });
            }
        } else {
            // Multiple files or character set - count monsters vs characters
            const monsterCount = importedCharacters.filter(c => c.data._sheetType === 'monster').length;
            const characterCount = importedCount - monsterCount;

            let message = '';
            let title = 'Import Complete';

            if (wasSetImport && setName) {
                message = `Loaded set "${setName}"\n\n`;
                title = 'Set Loaded';
            }

            if (characterCount > 0 && monsterCount > 0) {
                message += `Imported ${characterCount} character(s) and ${monsterCount} monster(s)`;
            } else if (monsterCount > 0) {
                message += `Imported ${monsterCount} monster(s)`;
            } else {
                message += `Imported ${characterCount} character(s)`;
            }

            if (overwrites.length > 0) {
                message += `\n(${overwrites.length} overwritten)`;
            }
            if (errorCount > 0) {
                message += `\n${errorCount} file(s) failed to load.`;
            }
            showCustomAlert(message, {
                title: title,
                type: 'success',
                icon: wasSetImport ? '📦' : '📂'
            });
        }
    });

    event.target.value = '';
}

// Process data loaded from server (reuses logic from loadCharacterFromFile)
async function processServerLoadedData(jsonText, filename) {
    try {
        const parsed = JSON.parse(jsonText);

        // Function to extract character data array from various formats
        const extractCharacterDataArray = (parsed) => {
            if (Array.isArray(parsed)) {
                return parsed.map(data => {
                    const portrait = data._portraitImage || null;
                    const dataCopy = { ...data };
                    delete dataCopy._portraitImage;
                    return { data: dataCopy, portrait };
                });
            } else if (parsed.characters && Array.isArray(parsed.characters)) {
                return parsed.characters.map(c => {
                    const data = { ...c.data };
                    const portrait = c.portrait || data._portraitImage || null;
                    delete data._portraitImage;
                    return { data, portrait };
                });
            } else {
                const portrait = parsed._portraitImage || null;
                const dataCopy = { ...parsed };
                delete dataCopy._portraitImage;
                return [{ data: dataCopy, portrait }];
            }
        };

        const processSingleChar = async (charData, index, existingCharacters) => {
            const { data, portrait } = charData;
            const isMonster = data._sheetType === 'monster';
            let charName = isMonster ? (data.monster_type || `Imported Monster ${index + 1}`) : (data.name || `Imported Character ${index + 1}`);
            let existingIndex = existingCharacters.findIndex(c => c.name === charName);
            let characterToAdd;
            let shouldOverwrite = false;

            if (existingIndex !== -1) {
                if (isMonster) {
                    const baseName = charName;
                    let counter = 2;
                    while (existingCharacters.findIndex(c => c.name === charName) !== -1) {
                        charName = `${baseName} ${counter}`;
                        counter++;
                    }
                    data.monster_type = charName;
                    existingIndex = -1;
                } else {
                    const confirmed = await showCustomConfirm(
                        `Character "${charName}" already exists!\n\nDo you want to OVERWRITE the existing character?`,
                        { title: 'Character Exists', type: 'warning', icon: '⚠️', confirmText: 'Overwrite', cancelText: 'Cancel', confirmDanger: true }
                    );
                    if (!confirmed) return { skipped: true, name: charName };
                    shouldOverwrite = true;
                    characterToAdd = {
                        id: existingCharacters[existingIndex].id,
                        name: charName,
                        created: existingCharacters[existingIndex].created,
                        lastModified: Date.now(),
                        data: data,
                        portrait: null, // stored in per-char key below
                        system: existingCharacters[existingIndex].system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
                    };
                    if (window.setCharPortrait) window.setCharPortrait(characterToAdd.id, portrait);
                }
            }

            if (existingIndex === -1) {
                const _srvNewId = generateCharacterID();
                characterToAdd = {
                    id: _srvNewId,
                    name: charName,
                    created: Date.now(),
                    lastModified: Date.now(),
                    data: data,
                    portrait: null, // stored in per-char key below
                    system: typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
                };
                if (window.setCharPortrait) window.setCharPortrait(_srvNewId, portrait);
            }

            return { character: characterToAdd, name: charName, shouldOverwrite, existingIndex };
        };

        // Check if full backup
        if (parsed._exportType === 'full_backup') {
            const result = await handleFullBackupImportFromServer(parsed, filename);
            if (result.cancelled) return;
            if (result.characterResults && result.characterResults.length > 0) {
                commitImportedCharacters(result.characterResults);
            }
            return;
        }

        // Normal processing
        const characterDataArray = extractCharacterDataArray(parsed);
        const existingCharacters = getAllCharacters();
        const results = [];

        for (let i = 0; i < characterDataArray.length; i++) {
            const result = await processSingleChar(characterDataArray[i], i, existingCharacters);
            if (!result.skipped) {
                results.push(result);
                if (!result.shouldOverwrite) {
                    existingCharacters.push(result.character);
                }
            }
        }

        if (results.length > 0) {
            commitImportedCharacters(results);
            const isSet = characterDataArray.length > 1;
            if (isSet) {
                showCustomAlert(`Loaded ${results.length} character(s) from server.`, { title: 'Load Complete', type: 'success', icon: '📂' });
            } else {
                const entityType = results[0].character.data._sheetType === 'monster' ? 'Monster' : 'Character';
                showCustomAlert(`${entityType} "${results[0].name}" loaded from server!`, { title: 'Load Complete', type: 'success', icon: '📂' });
            }
        }

    } catch (err) {
        showCustomAlert('Error loading file from server: ' + err.message, { title: 'Load Error', type: 'danger', icon: '⚠️' });
    }
}

// Handle full backup import from server (same as handleFullBackupImport but without FileReader)
async function handleFullBackupImportFromServer(backupData, fileName) {
    const loadOptionsResult = await showLoadOptionsDialog(fileName);
    if (!loadOptionsResult.loadType) return { cancelled: true };

    if (loadOptionsResult.loadType === 'character') {
        // Character only from backup
        const charData = backupData.character;
        const existingCharacters = getAllCharacters();
        const isMonster = charData.data._sheetType === 'monster';
        let charName = isMonster ? (charData.data.monster_type || 'Imported Monster') : (charData.name || charData.data.name || 'Imported Character');
        let existingIndex = existingCharacters.findIndex(c => c.name === charName);
        let characterToAdd;
        let shouldOverwrite = false;

        if (existingIndex !== -1) {
            const confirmed = await showCustomConfirm(
                `Character "${charName}" already exists!\n\nDo you want to OVERWRITE the existing character?`,
                { title: 'Character Exists', type: 'warning', icon: '⚠️', confirmText: 'Overwrite', cancelText: 'Cancel', confirmDanger: true }
            );
            if (!confirmed) return { cancelled: true };
            shouldOverwrite = true;
            characterToAdd = {
                id: existingCharacters[existingIndex].id,
                name: charName,
                created: existingCharacters[existingIndex].created,
                lastModified: Date.now(),
                data: charData.data,
                portrait: null, // stored in per-char key below
                system: charData.system || existingCharacters[existingIndex].system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
            };
            if (window.setCharPortrait) window.setCharPortrait(characterToAdd.id, charData.portrait || null);
        } else {
            const _fbsId = generateCharacterID();
            characterToAdd = {
                id: _fbsId,
                name: charName,
                created: Date.now(),
                lastModified: Date.now(),
                data: charData.data,
                portrait: null, // stored in per-char key below
                system: charData.system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
            };
            if (window.setCharPortrait) window.setCharPortrait(_fbsId, charData.portrait || null);
        }

        return { characterResults: [{ character: characterToAdd, name: charName, shouldOverwrite, existingIndex }] };
    }

    // Full restore - restore settings etc.
    try {
        if (backupData.notepad) {
            if (backupData.notepad.content) appStorage.setItem('coc_notepad_content', backupData.notepad.content);
            if (backupData.notepad.currentFile) appStorage.setItem('coc_notepad_filename', backupData.notepad.currentFile);
            const notepadTextarea = document.getElementById('notepadTextarea');
            if (notepadTextarea && backupData.notepad.content) notepadTextarea.value = backupData.notepad.content;
        }
        if (backupData.playerHandouts && Array.isArray(backupData.playerHandouts)) {
            appStorage.setItem('coc_player_handouts', JSON.stringify(backupData.playerHandouts));
            if (window.refreshPlayerHandoutsList) window.refreshPlayerHandoutsList();
        }
        if (backupData.houseRules && typeof backupData.houseRules === 'object') {
            appStorage.setItem('coc_house_rules', JSON.stringify(backupData.houseRules));
        }
        if (backupData.settings) {
            const s = backupData.settings;
            if (s.darkMode !== undefined) {
                appStorage.setItem('coc_darkMode', s.darkMode);
                document.body.classList.toggle('dark-mode', s.darkMode === 'true');
            }
            if (s.snapToEdge !== undefined) appStorage.setItem('coc_snapToEdge', s.snapToEdge);
            if (s.lightDragMode !== undefined) appStorage.setItem('coc_lightDragMode', s.lightDragMode);
            if (s.iconSizePreset !== undefined && s.iconSizePreset !== null) {
                appStorage.setItem('coc_icon_size_settings', String(s.iconSizePreset));
                if (typeof window.applyIconSizePresetFromData === 'function') {
                    window.applyIconSizePresetFromData(s.iconSizePreset);
                } else if (typeof window.applyIconSizeSettingsOnLoad === 'function') {
                    window.applyIconSizeSettingsOnLoad();
                }
            }
            if (s.taskbarSettings && typeof s.taskbarSettings === 'object' && Object.keys(s.taskbarSettings).length > 0) {
                appStorage.setItem('coc_taskbar_settings', JSON.stringify(s.taskbarSettings));
                if (typeof window.applyTaskbarSettingsFromData === 'function') {
                    window.applyTaskbarSettingsFromData(s.taskbarSettings);
                } else if (typeof window.applyTaskbarSettingsOnLoad === 'function') {
                    window.applyTaskbarSettingsOnLoad();
                }
            }
            if (s.windowTopSettings && typeof s.windowTopSettings === 'object' && Object.keys(s.windowTopSettings).length > 0) {
                appStorage.setItem('coc_window_top_settings', JSON.stringify(s.windowTopSettings));
                if (typeof window.applyWindowTopSettingsFromData === 'function') {
                    window.applyWindowTopSettingsFromData(s.windowTopSettings);
                } else if (typeof window.applyWindowTopSettingsOnLoad === 'function') {
                    window.applyWindowTopSettingsOnLoad();
                }
            } else if (s.taskbarSettings && s.taskbarSettings.windowTopSize) {
                const legacyWindowTop = { size: s.taskbarSettings.windowTopSize };
                appStorage.setItem('coc_window_top_settings', JSON.stringify(legacyWindowTop));
                if (typeof window.applyWindowTopSettingsFromData === 'function') {
                    window.applyWindowTopSettingsFromData(legacyWindowTop);
                }
            }
            if (s.mousePointerSettings && typeof s.mousePointerSettings === 'object' && Object.keys(s.mousePointerSettings).length > 0) {
                appStorage.setItem('coc_mouse_pointer_settings', JSON.stringify(s.mousePointerSettings));
                if (typeof window.applyMousePointerSettingsFromData === 'function') {
                    window.applyMousePointerSettingsFromData(s.mousePointerSettings);
                } else if (typeof window.applyMousePointerSettingsOnLoad === 'function') {
                    window.applyMousePointerSettingsOnLoad();
                }
            }
            if (s.fontSettings && Object.keys(s.fontSettings).length > 0) {
                appStorage.setItem('coc_fontSettings', JSON.stringify(s.fontSettings));
                if (window.applyFontSettings) window.applyFontSettings(s.fontSettings);
            }
            if (s.colorSettings && Object.keys(s.colorSettings).length > 0) {
                appStorage.setItem('coc_colorSettings', JSON.stringify(s.colorSettings));
                if (window.applyColorSettings) window.applyColorSettings(s.colorSettings);
            }
            if (s.wallpaperSettings && Object.keys(s.wallpaperSettings).length > 0) {
                appStorage.setItem('coc_wallpaper', JSON.stringify(s.wallpaperSettings));
                if (window.applyWallpaper) window.applyWallpaper(s.wallpaperSettings);
            }
            if (s.screensaverSettings && Object.keys(s.screensaverSettings).length > 0) {
                appStorage.setItem('coc_screensaver_settings', JSON.stringify(s.screensaverSettings));
            }
            if (s.currentSystem) appStorage.setItem('coc_current_system', s.currentSystem);
        }
        if (backupData.windowStates && Object.keys(backupData.windowStates).length > 0) {
            appStorage.setItem('coc_window_states', JSON.stringify(backupData.windowStates));
        }
        if (backupData.connectionSettings) {
            if (backupData.connectionSettings.serverUrl) appStorage.setItem('coc_server_url', backupData.connectionSettings.serverUrl);
            if (backupData.connectionSettings.sessionName) appStorage.setItem('coc_session_name', backupData.connectionSettings.sessionName);
        }
        restoreRecentServerDocumentsFromBackup(backupData);

        // Process the character
        const charData = backupData.character;
        const existingCharacters = getAllCharacters();
        const isMonster = charData.data._sheetType === 'monster';
        let charName = isMonster ? (charData.data.monster_type || 'Imported Monster') : (charData.name || charData.data.name || 'Imported Character');
        let existingIndex = existingCharacters.findIndex(c => c.name === charName);
        let characterToAdd;
        let shouldOverwrite = false;

        if (existingIndex !== -1) {
            const confirmed = await showCustomConfirm(
                `Character "${charName}" already exists!\n\nDo you want to OVERWRITE the existing character?`,
                { title: 'Character Exists', type: 'warning', icon: '⚠️', confirmText: 'Overwrite', cancelText: 'Cancel', confirmDanger: true }
            );
            if (!confirmed) {
                if (window.showExperienceNotification) window.showExperienceNotification('📦 Settings restored (character skipped)', '#4CAF50', 'white', 4000);
                return { characterResults: [] };
            }
            shouldOverwrite = true;
            characterToAdd = {
                id: existingCharacters[existingIndex].id,
                name: charName,
                created: existingCharacters[existingIndex].created,
                lastModified: Date.now(),
                data: charData.data,
                portrait: null, // stored in per-char key below
                system: charData.system || existingCharacters[existingIndex].system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
            };
            if (window.setCharPortrait) window.setCharPortrait(characterToAdd.id, charData.portrait || null);
        } else {
            const _hfbsId = generateCharacterID();
            characterToAdd = {
                id: _hfbsId,
                name: charName,
                created: Date.now(),
                lastModified: Date.now(),
                data: charData.data,
                portrait: null, // stored in per-char key below
                system: charData.system || (typeof getSelectedSystem === 'function' ? getSelectedSystem() : null)
            };
            if (window.setCharPortrait) window.setCharPortrait(_hfbsId, charData.portrait || null);
        }

        if (window.showExperienceNotification) window.showExperienceNotification('📦 Full backup restored from server!', '#4CAF50', 'white', 4000);
        return { characterResults: [{ character: characterToAdd, name: charName, shouldOverwrite, existingIndex }] };
    } catch (error) {
        if (window.showExperienceNotification) window.showExperienceNotification('❌ Error restoring backup', '#f44336', 'white', 4000);
        return { cancelled: true };
    }
}

// Commit imported characters to storage and update UI
function commitImportedCharacters(results) {
    const characters = getAllCharacters();
    const overwrites = results.filter(r => r.shouldOverwrite);
    const newChars = results.filter(r => !r.shouldOverwrite);

    overwrites.forEach(r => {
        characters[r.existingIndex] = r.character;
    });
    newChars.forEach(r => {
        characters.push(r.character);
    });

    saveAllCharacters(characters);
    updateCharacterSelect();

    const lastChar = results[results.length - 1].character;
    loadCharacter(lastChar.id);

    if (lastChar.data._sheetType === 'monster') {
        switchSheetType('monster');
        const monsterSheet = document.getElementById('sheetContainerMonster');
        if (monsterSheet) monsterSheet.style.display = '';
        if (typeof updateMonsterTypeDropdown === 'function') updateMonsterTypeDropdown();
    }

    if (!window.isKeeperMode()) {
        const sheetData = getAllFields();
        if (sheetData && Object.keys(sheetData).length > 0) {
            debouncedSheetSync('SL');
        }
    }
}

// Expose server load function globally
window.processServerLoadedData = processServerLoadedData;
window.buildFullBackupData = buildFullBackupData;


// ============================================================================
// TEXT EXPORT FUNCTIONS
// ============================================================================

// Export character data to text format
function exportCharacterToText(format = '1990s') {
    // Get all character data
    const data = typeof getAllFields === 'function' ? getAllFields() : {};

    // Check if we're on monster sheet
    const isMonsterSheet = document.querySelector('.sheet-page-monster')?.classList.contains('active') ||
                          document.getElementById('monster_type')?.value;

    if (isMonsterSheet && data.monster_type) {
        return exportMonsterToText(data, format);
    }

    return exportInvestigatorToText(data, format);
}

// Export investigator (character) to text
function exportInvestigatorToText(data, format) {
    // Route to 7e export if format is 7e
    if (format === '7e') {
        return exportInvestigatorToText7e(data);
    }

    // Route to 4e export if format is 4e
    if (format === '4e') {
        return exportInvestigatorToText4e(data);
    }

    const lines = [];

    // Get basic info
    const name = data.name || 'Unnamed Investigator';
    const occupation = data.occupation || '';
    const age = data.age || '';

    // First line: Name, Occupation, age XX
    let firstLine = name;
    if (occupation) firstLine += `, ${occupation}`;
    if (age) firstLine += `, age ${age}`;
    lines.push(firstLine);

    // Statistics - Line 1: STR CON SIZ INT POW
    const statsLine1 = [];
    const line1Fields = ['str', 'con', 'siz', 'int', 'pow'];
    const line1Names = ['STR', 'CON', 'SIZ', 'INT', 'POW'];
    for (let i = 0; i < line1Fields.length; i++) {
        const value = data[line1Fields[i]];
        if (value) {
            statsLine1.push(`${line1Names[i]} ${value}`);
        }
    }
    if (statsLine1.length > 0) {
        lines.push(statsLine1.join('  '));
    }

    // Statistics - Line 2: DEX APP EDU SAN HP
    const statsLine2 = [];
    const line2Fields = ['dex', 'app', 'edu'];
    const line2Names = ['DEX', 'APP', 'EDU'];
    for (let i = 0; i < line2Fields.length; i++) {
        const value = data[line2Fields[i]];
        if (value) {
            statsLine2.push(`${line2Names[i]} ${value}`);
        }
    }
    // Add SAN and HP
    if (data.san) statsLine2.push(`SAN ${data.san}`);
    // HP is calculated as (CON + SIZ) / 2 rounded up
    let hp = data.hp_stat || data.hitPoints;
    if (!hp) {
        const con = parseInt(data.con) || 0;
        const siz = parseInt(data.siz) || 0;
        if (con > 0 && siz > 0) {
            hp = Math.ceil((con + siz) / 2);
        }
    }
    if (hp) statsLine2.push(`HP ${hp}`);
    if (statsLine2.length > 0) {
        lines.push(statsLine2.join('  '));
    }

    // Damage Bonus on its own line
    const db = data.damageBonus;
    if (db) {
        const dbDisplay = (db === '0' || db === 'none' || db === 'None') ? 'None' : db;
        lines.push(`Damage Bonus: ${dbDisplay}`);
    }

    // Weapons
    const weapons = [];

    // Check if this is 4E (4E uses weapon slots for actual weapons, not fixed unarmed combat)
    const is4E = document.body.classList.contains('system-coc-4e');

    // Fixed melee weapons 1-4 with names and base chances (only for non-4E systems)
    const fixedWeapons = is4E ? {} : {
        1: { name: 'Fist/Punch', base: 50 },
        2: { name: 'Head Butt', base: 10 },
        3: { name: 'Kick', base: 25 },
        4: { name: 'Grapple', base: 25 }
    };

    for (let i = 1; i <= 19; i++) {
        const weaponName = data[`weapon${i}_name`];
        const weaponAttack = data[`weapon${i}_attack`];
        const weaponDamage = data[`weapon${i}_damage`];

        // For weapons 1-4 in non-4E: use fixed name, only export if above base chance
        if (fixedWeapons[i]) {
            const attackVal = parseInt(weaponAttack) || 0;
            if (attackVal > fixedWeapons[i].base) {
                let weaponStr = fixedWeapons[i].name;
                weaponStr += ` ${attackVal}%`;
                if (weaponDamage) weaponStr += `, damage ${weaponDamage}`;
                weapons.push(weaponStr);
            }
        } else if (weaponName || weaponAttack) {
            // For other weapons (or all weapons in 4E): use weapon name field
            let weaponStr = weaponName || `Weapon ${i}`;
            if (weaponAttack) {
                const attackVal = weaponAttack.toString().replace('%', '');
                weaponStr += ` ${attackVal}%`;
            }
            if (weaponDamage) weaponStr += `, damage ${weaponDamage}`;
            weapons.push(weaponStr);
        }
    }
    if (weapons.length > 0) {
        // First weapon with "Weapons:" prefix, rest on their own lines
        lines.push('Weapons: ' + weapons[0]);
        for (let i = 1; i < weapons.length; i++) {
            lines.push(weapons[i]);
        }
    }

    // Skills - separate regular skills from languages
    const skills = [];
    const languages = [];
    const skillNameMap = getSkillNameMap();

    // Check all skill fields
    for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('skill_') && value && !key.includes('_name') && !key.includes('_type')) {
            const skillValue = parseInt(value);
            if (skillValue > 0) {
                // Get display name
                let skillName = skillNameMap[key] || key.replace('skill_', '').replace(/([A-Z])/g, ' $1').trim();
                let isLanguage = false;

                // Handle custom skills
                if (key.includes('custom')) {
                    const customNum = key.match(/custom(\d+)/)?.[1];
                    if (customNum) {
                        const customName = data[`skill_custom${customNum}_name`];
                        if (customName) {
                            skillName = customName;
                            // Check if custom skill is a language
                            if (customName.toLowerCase().startsWith('language')) {
                                isLanguage = true;
                                // Extract language name from "Language (French)" or "Language: French"
                                const langMatch = customName.match(/language[:\s(]+([^)]+)/i);
                                if (langMatch) {
                                    skillName = langMatch[1].trim();
                                }
                            }
                        }
                    }
                }

                // Handle language fields
                if (key === 'skill_languageOther' && data.skill_languageOther_type) {
                    skillName = data.skill_languageOther_type;
                    isLanguage = true;
                } else if (key === 'skill_ownLanguage' || key.includes('anguage')) {
                    isLanguage = true;
                    if (key === 'skill_ownLanguage') {
                        skillName = data.skill_ownLanguage_type || 'Own Language';
                    }
                }

                if (isLanguage) {
                    languages.push({ name: skillName, value: skillValue });
                } else {
                    skills.push({ name: skillName, value: skillValue });
                }
            }
        }
    }

    // Sort skills and languages alphabetically
    skills.sort((a, b) => a.name.localeCompare(b.name));
    languages.sort((a, b) => a.name.localeCompare(b.name));

    if (skills.length > 0 || languages.length > 0) {
        let skillLine = 'Skills: ';
        const skillStrings = skills.map(s => `${s.name} ${s.value}%`);
        skillLine += skillStrings.join(', ');

        // Add languages as separate section
        if (languages.length > 0) {
            const langStrings = languages.map(l => `${l.name} ${l.value}%`);
            if (skills.length > 0) skillLine += '; ';
            skillLine += 'Languages: ' + langStrings.join(', ');
        }
        lines.push(skillLine);
    }

    // Spells
    const spells = [];
    for (let i = 1; i <= 20; i++) {
        const spell = data[`spell${i}`];
        if (spell) {
            spells.push(spell);
        }
    }
    if (spells.length > 0) {
        lines.push('Spells: ' + spells.join(', '));
    }

    // Equipment/Notes (only in verbose mode)
    if (format === 'verbose') {
        if (data.equipment || data.possessions) {
            lines.push('Equipment: ' + (data.equipment || data.possessions));
        }
        if (data.backstory || data.personalHistory) {
            lines.push('Background: ' + (data.backstory || data.personalHistory));
        }
    }

    return lines.join('\n').trim();
}

// Export investigator to 7th Edition text format
function exportInvestigatorToText7e(data) {
    const lines = [];

    // Get basic info
    const name = data.name || 'Unnamed Investigator';
    const occupation = data.occupation || '';
    const age = data.age || '';

    // First line: Name, Occupation
    let firstLine = name;
    if (occupation) firstLine += `, ${occupation}`;
    if (age) firstLine += `, age ${age}`;
    lines.push(firstLine);

    // Statistics - Line 1: STR APP CON SIZ DEX INT (7e order)
    const statsLine1 = [];
    const line1Fields = ['str', 'app', 'con', 'siz', 'dex', 'int'];
    const line1Names = ['STR', 'APP', 'CON', 'SIZ', 'DEX', 'INT'];
    for (let i = 0; i < line1Fields.length; i++) {
        const value = data[line1Fields[i]];
        if (value) {
            statsLine1.push(`${line1Names[i]} ${value}`);
        }
    }
    if (statsLine1.length > 0) {
        lines.push(statsLine1.join(' '));
    }

    // Statistics - Line 2: POW EDU SAN HP
    const statsLine2 = [];
    if (data.pow) statsLine2.push(`POW ${data.pow}`);
    if (data.edu) statsLine2.push(`EDU ${data.edu}`);
    if (data.san) statsLine2.push(`SAN ${data.san}`);

    // HP calculated from CON + SIZ / 10 rounded down in 7e
    let hp = data.hp_stat || data.hitPoints;
    if (!hp) {
        const con = parseInt(data.con) || 0;
        const siz = parseInt(data.siz) || 0;
        if (con > 0 && siz > 0) {
            hp = Math.floor((con + siz) / 10);
        }
    }
    if (hp) statsLine2.push(`HP ${hp}`);
    if (statsLine2.length > 0) {
        lines.push(statsLine2.join(' '));
    }

    // Damage Bonus, Build, Move line
    const dbLine = [];
    const db = data.damageBonus || data.damage_bonus;
    if (db) {
        const dbDisplay = (db === '0' || db === 'none' || db === 'None') ? 'None' : db;
        dbLine.push(`Damage Bonus: ${dbDisplay}`);
    }
    if (data.build) dbLine.push(`Build: ${data.build}`);
    if (data.move) dbLine.push(`Move: ${data.move}`);
    if (dbLine.length > 0) {
        lines.push(dbLine.join(' '));
    }

    // Combat skills - Fighting, Firearms, Dodge
    // Fighting (Brawl)
    const fighting = data.skill_fighting;
    if (fighting) {
        const fightingVal = parseInt(fighting);
        const half = Math.floor(fightingVal / 2);
        const fifth = Math.floor(fightingVal / 5);
        let fightingLine = `Fighting (Brawl) ${fightingVal}% (${half}/${fifth})`;

        // Check for Brawl damage from weapon1 (usually Brawl)
        const brawlDamage = data.weapon1_damage;
        if (brawlDamage) {
            fightingLine += `, damage ${brawlDamage}`;
        }
        lines.push(fightingLine);
    }

    // Additional melee weapons (weapons that aren't Brawl or firearms)
    const meleeWeapons = [];
    for (let i = 1; i <= 8; i++) {
        const weaponName = data[`weapon${i}_name`];
        const weaponAttack = data[`weapon${i}_attack`];
        const weaponDamage = data[`weapon${i}_damage`];

        if (weaponName && weaponAttack) {
            const nameLower = weaponName.toLowerCase();
            // Skip Brawl (handled above) and firearms
            if (nameLower === 'brawl' || nameLower.includes('pistol') ||
                nameLower.includes('revolver') || nameLower.includes('rifle') ||
                nameLower.includes('shotgun') || nameLower.includes('auto') ||
                /\.\d{2}/.test(nameLower)) {
                continue;
            }

            let weaponStr = `${weaponName}`;
            const attackVal = parseInt(weaponAttack) || 0;
            if (attackVal > 0) {
                const half = Math.floor(attackVal / 2);
                const fifth = Math.floor(attackVal / 5);
                weaponStr += ` ${attackVal}% (${half}/${fifth})`;
            }
            if (weaponDamage) weaponStr += `, damage ${weaponDamage}`;
            meleeWeapons.push(weaponStr);
        }
    }
    if (meleeWeapons.length > 0) {
        for (const weapon of meleeWeapons) {
            lines.push(weapon);
        }
    }

    // Firearms - Handgun
    const handgun = data.skill_handgun;
    if (handgun) {
        const handgunVal = parseInt(handgun);
        const half = Math.floor(handgunVal / 2);
        const fifth = Math.floor(handgunVal / 5);

        // Try to find the firearm weapon name and damage
        let firearmName = 'Handgun';
        let firearmDamage = '';
        for (let i = 1; i <= 8; i++) {
            const weaponName = data[`weapon${i}_name`];
            if (weaponName) {
                const nameLower = weaponName.toLowerCase();
                if (nameLower.includes('pistol') || nameLower.includes('revolver') ||
                    nameLower.includes('auto') || nameLower.includes('derringer') ||
                    /\.\d{2}/.test(nameLower)) {
                    firearmName = weaponName;
                    firearmDamage = data[`weapon${i}_damage`] || '';
                    break;
                }
            }
        }

        let firearmLine = `Firearms (${firearmName}) ${handgunVal}% (${half}/${fifth})`;
        if (firearmDamage) firearmLine += `, damage ${firearmDamage}`;
        lines.push(firearmLine);
    }

    // Firearms - Rifle/Shotgun
    const rifle = data.skill_rifle;
    if (rifle) {
        const rifleVal = parseInt(rifle);
        const half = Math.floor(rifleVal / 2);
        const fifth = Math.floor(rifleVal / 5);

        // Try to find the rifle/shotgun weapon name and damage
        let rifleName = 'Rifle/Shotgun';
        let rifleDamage = '';
        for (let i = 1; i <= 8; i++) {
            const weaponName = data[`weapon${i}_name`];
            if (weaponName) {
                const nameLower = weaponName.toLowerCase();
                if (nameLower.includes('rifle') || nameLower.includes('shotgun')) {
                    rifleName = weaponName;
                    rifleDamage = data[`weapon${i}_damage`] || '';
                    break;
                }
            }
        }

        let rifleLine = `Firearms (${rifleName}) ${rifleVal}% (${half}/${fifth})`;
        if (rifleDamage) rifleLine += `, damage ${rifleDamage}`;
        lines.push(rifleLine);
    }

    // Dodge
    const dodge = data.skill_dodge;
    if (dodge) {
        const dodgeVal = parseInt(dodge);
        const half = Math.floor(dodgeVal / 2);
        const fifth = Math.floor(dodgeVal / 5);
        lines.push(`Dodge ${dodgeVal}% (${half}/${fifth})`);
    }

    // Armor
    const armor = data.armor;
    if (armor) {
        lines.push(`Armor: ${armor}`);
    } else {
        lines.push('Armor: None.');
    }

    // Skills - exclude combat skills (Fighting, Handgun, Rifle, Dodge, fighting_dup)
    const skills = [];
    const languages = [];
    const skillNameMap = getSkillNameMap();
    const combatSkillIds = ['skill_fighting', 'skill_fighting_dup', 'skill_handgun', 'skill_rifle', 'skill_dodge'];

    for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('skill_') && value && !key.includes('_name') &&
            !key.includes('_type') && !key.includes('_half') && !key.includes('_fifth') &&
            !combatSkillIds.includes(key)) {
            const skillValue = parseInt(value);
            if (skillValue > 0) {
                let skillName = skillNameMap[key] || key.replace('skill_', '').replace(/([A-Z])/g, ' $1').trim();
                let isLanguage = false;

                // Handle custom skills
                if (key.includes('custom')) {
                    const customNum = key.match(/custom(\d+)/)?.[1];
                    if (customNum) {
                        const customName = data[`skill_custom${customNum}_name`];
                        if (customName) {
                            skillName = customName;
                            if (customName.toLowerCase().startsWith('language')) {
                                isLanguage = true;
                                const langMatch = customName.match(/language[:\s(]+([^)]+)/i);
                                if (langMatch) {
                                    skillName = langMatch[1].trim();
                                }
                            }
                        }
                    }
                }

                // Handle language fields
                if (key === 'skill_languageOther' && data.skill_languageOther_type) {
                    skillName = data.skill_languageOther_type;
                    isLanguage = true;
                } else if (key === 'skill_ownLanguage' || key.includes('anguage')) {
                    isLanguage = true;
                    if (key === 'skill_ownLanguage') {
                        skillName = data.skill_ownLanguage_type || 'Own Language';
                    }
                }

                if (isLanguage) {
                    languages.push({ name: skillName, value: skillValue });
                } else {
                    skills.push({ name: skillName, value: skillValue });
                }
            }
        }
    }

    // Sort and output skills
    skills.sort((a, b) => a.name.localeCompare(b.name));
    languages.sort((a, b) => a.name.localeCompare(b.name));

    if (skills.length > 0) {
        const skillStrings = skills.map(s => `${s.name} ${s.value}%`);
        lines.push('Skills: ' + skillStrings.join(', ') + '.');
    }

    if (languages.length > 0) {
        const langStrings = languages.map(l => `${l.name} ${l.value}%`);
        lines.push('Languages: ' + langStrings.join(', ') + '.');
    }

    // Spells
    const spells = [];
    for (let i = 1; i <= 20; i++) {
        const spell = data[`spell${i}`];
        if (spell) {
            spells.push(spell);
        }
    }
    if (spells.length > 0) {
        lines.push('Spells: ' + spells.join(', ') + '.');
    }

    return lines.join('\n').trim();
}

// Export investigator to 4th Edition text format
function exportInvestigatorToText4e(data) {
    const lines = [];

    // Get basic info
    const name = data.name || 'Unnamed Investigator';
    const occupation = data.occupation || '';
    const age = data.age || '';

    // First line: Name, Occupation, age XX
    let firstLine = name;
    if (occupation) firstLine += `, ${occupation}`;
    if (age) firstLine += `, age ${age}`;
    lines.push(firstLine);

    // Statistics - Line 1: STR CON SIZ INT POW (4E order)
    const statsLine1 = [];
    const line1Fields = ['str', 'con', 'siz', 'int', 'pow'];
    const line1Names = ['STR', 'CON', 'SIZ', 'INT', 'POW'];
    for (let i = 0; i < line1Fields.length; i++) {
        const value = data[line1Fields[i]];
        if (value) {
            statsLine1.push(`${line1Names[i]} ${value}`);
        }
    }
    if (statsLine1.length > 0) {
        lines.push(statsLine1.join('  '));
    }

    // Statistics - Line 2: DEX APP EDU SAN HP
    const statsLine2 = [];
    const line2Fields = ['dex', 'app', 'edu'];
    const line2Names = ['DEX', 'APP', 'EDU'];
    for (let i = 0; i < line2Fields.length; i++) {
        const value = data[line2Fields[i]];
        if (value) {
            statsLine2.push(`${line2Names[i]} ${value}`);
        }
    }
    // Add SAN and HP
    if (data.san) statsLine2.push(`SAN ${data.san}`);
    // HP is calculated as (CON + SIZ) / 2 rounded up in 4E
    let hp = data.hp_stat || data.hitPoints;
    if (!hp) {
        const con = parseInt(data.con) || 0;
        const siz = parseInt(data.siz) || 0;
        if (con > 0 && siz > 0) {
            hp = Math.ceil((con + siz) / 2);
        }
    }
    if (hp) statsLine2.push(`HP ${hp}`);
    if (statsLine2.length > 0) {
        lines.push(statsLine2.join('  '));
    }

    // Damage Bonus on its own line
    const db = data.damageBonus;
    if (db) {
        const dbDisplay = (db === '0' || db === 'none' || db === 'None') ? 'None' : db;
        lines.push(`Damage Bonus: ${dbDisplay}`);
    }

    // Weapons - 4E has 6 weapon slots, all are user-defined weapons
    const weapons = [];
    for (let i = 1; i <= 6; i++) {
        const weaponName = data[`weapon${i}_name`];
        const weaponAttack = data[`weapon${i}_attack`];
        const weaponDamage = data[`weapon${i}_damage`];

        // Export any weapon that has a name or attack value
        if (weaponName || weaponAttack) {
            let weaponStr = weaponName || `Weapon ${i}`;
            if (weaponAttack) {
                const attackVal = weaponAttack.toString().replace('%', '');
                weaponStr += ` ${attackVal}%`;
            }
            if (weaponDamage) weaponStr += `, damage ${weaponDamage}`;
            weapons.push(weaponStr);
        }
    }
    if (weapons.length > 0) {
        lines.push('Weapons: ' + weapons[0]);
        for (let i = 1; i < weapons.length; i++) {
            lines.push(weapons[i]);
        }
    }

    // Skills - separate regular skills from languages
    const skills = [];
    const languages = [];
    const skillNameMap = getSkillNameMap();

    // Check all skill fields
    for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('skill_') && value && !key.includes('_name') && !key.includes('_type') && !key.includes('_default')) {
            const skillValue = parseInt(value);
            if (skillValue > 0) {
                // Get display name
                let skillName = skillNameMap[key] || key.replace('skill_', '').replace(/([A-Z])/g, ' $1').trim();
                let isLanguage = false;

                // Handle custom skills
                if (key.includes('custom')) {
                    const customNum = key.match(/custom(\d+)/)?.[1];
                    if (customNum !== undefined) {
                        const customName = data[`skill_custom${customNum}_name`];
                        if (customName) {
                            skillName = customName;
                            // Check if custom skill is a language
                            if (customName.toLowerCase().startsWith('language')) {
                                isLanguage = true;
                                const langMatch = customName.match(/language[:\s(]+([^)]+)/i);
                                if (langMatch) {
                                    skillName = langMatch[1].trim();
                                }
                            }
                        }
                    }
                }

                // Handle language fields
                if (key === 'skill_languageOther' && data.skill_languageOther_type) {
                    skillName = data.skill_languageOther_type;
                    isLanguage = true;
                } else if (key === 'skill_ownLanguage' || key.includes('anguage')) {
                    isLanguage = true;
                    if (key === 'skill_ownLanguage') {
                        skillName = data.skill_ownLanguage_type || 'Own Language';
                    }
                }

                // Skip skills at base value (0) or undefined
                if (isLanguage) {
                    languages.push({ name: skillName, value: skillValue });
                } else {
                    skills.push({ name: skillName, value: skillValue });
                }
            }
        }
    }

    // Sort skills and languages alphabetically
    skills.sort((a, b) => a.name.localeCompare(b.name));
    languages.sort((a, b) => a.name.localeCompare(b.name));

    if (skills.length > 0 || languages.length > 0) {
        let skillLine = 'Skills: ';
        const skillStrings = skills.map(s => `${s.name} ${s.value}%`);
        skillLine += skillStrings.join(', ');

        // Add languages as separate section
        if (languages.length > 0) {
            const langStrings = languages.map(l => `${l.name} ${l.value}%`);
            if (skills.length > 0) skillLine += '; ';
            skillLine += 'Languages: ' + langStrings.join(', ');
        }
        lines.push(skillLine);
    }

    // Background - Personal notes from the back page
    const personalHistory = data.personalHistoryTop || data.personalHistory || '';
    if (personalHistory && personalHistory.trim()) {
        lines.push('');
        lines.push('Background:');
        lines.push(personalHistory.trim());
    }

    return lines.join('\n').trim();
}

// Export monster to text
function exportMonsterToText(data, format) {
    const lines = [];

    // Monster name/type
    const monsterType = data.monster_type || 'Unknown Creature';
    lines.push(monsterType);
    lines.push('');

    // Statistics
    const stats = [];
    const statFields = ['monster_str', 'monster_con', 'monster_siz', 'monster_int', 'monster_pow', 'monster_dex'];
    const statNames = ['STR', 'CON', 'SIZ', 'INT', 'POW', 'DEX'];

    for (let i = 0; i < statFields.length; i++) {
        const value = data[statFields[i]];
        if (value) {
            stats.push(`${statNames[i]} ${value}`);
        }
    }

    if (stats.length > 0) {
        lines.push(stats.join(' '));
    }

    // Move and HP
    const moveHP = [];
    if (data.monster_move) {
        let moveStr = `MOV ${data.monster_move}`;
        if (data.monster_move2) moveStr += `/${data.monster_move2}`;
        moveHP.push(moveStr);
    }
    if (data.monster_hp_stat) {
        moveHP.push(`HP ${data.monster_hp_stat}`);
    }
    if (moveHP.length > 0) {
        lines.push(moveHP.join(' '));
    }
    lines.push('');

    // Weapons
    const weapons = [];
    for (let i = 1; i <= 3; i++) {
        const name = data[`monster_weapon${i}_name`];
        const attack = data[`monster_weapon${i}_attack`];
        const damage = data[`monster_weapon${i}_damage`];

        if (name) {
            let weaponStr = name;
            if (attack) weaponStr += ` ${attack}%`;
            if (damage) weaponStr += `, damage ${damage}`;
            weapons.push(weaponStr);
        }
    }

    if (weapons.length > 0) {
        lines.push('Weapons: ' + weapons.join('; ') + '.');
    } else {
        lines.push('Weapons: none.');
    }

    // Armor
    if (data.monster_armor && data.monster_armor !== 'none') {
        lines.push(`Armor: ${data.monster_armor} point${parseInt(data.monster_armor) !== 1 ? 's' : ''}.`);
    }

    // Spells
    const spells = [];
    for (let i = 1; i <= 9; i++) {
        const spell = data[`monster_spell${i}`];
        if (spell) {
            spells.push(spell);
        }
    }

    if (spells.length > 0) {
        lines.push('Spells: ' + spells.join(', ') + '.');
    } else {
        lines.push('Spells: none.');
    }

    // SAN loss
    if (data.monster_san_loss && data.monster_san_loss !== 'none') {
        lines.push(`Sanity Loss: ${data.monster_san_loss} SAN.`);
    }

    // Description
    if (data.monster_description) {
        lines.push('');
        lines.push(data.monster_description);
    }

    return lines.join('\n').trim();
}

// Helper function to get skill name mapping
function getSkillNameMap() {
    return {
        'skill_accounting': 'Accounting',
        'skill_anthropology': 'Anthropology',
        'skill_appraise': 'Appraise',
        'skill_archaeology': 'Archaeology',
        'skill_art': 'Art',
        'skill_artCraft': 'Art/Craft',
        'skill_astronomy': 'Astronomy',
        'skill_bargain': 'Bargain',
        'skill_biology': 'Biology',
        'skill_charm': 'Charm',
        'skill_chemistry': 'Chemistry',
        'skill_climb': 'Climb',
        'skill_computerUse': 'Computer Use',
        'skill_conceal': 'Conceal',
        'skill_craft': 'Craft',
        'skill_creditRating': 'Credit Rating',
        'skill_cthulhuMythos': 'Cthulhu Mythos',
        'skill_disguise': 'Disguise',
        'skill_dodge': 'Dodge',
        'skill_driveAuto': 'Drive Auto',
        'skill_driveCarriage': 'Drive Carriage',
        'skill_electricalRepair': 'Electrical Repair',
        'skill_electronics': 'Electronics',
        'skill_fastTalk': 'Fast Talk',
        'skill_fighting': 'Fighting (Brawl)',
        'skill_fighting_dup': 'Fighting (Brawl)',
        'skill_firearms': 'Firearms',
        'skill_firstAid': 'First Aid',
        'skill_geology': 'Geology',
        'skill_handgun': 'Firearms (Handgun)',
        'skill_hide': 'Hide',
        'skill_history': 'History',
        'skill_intimidate': 'Intimidate',
        'skill_jump': 'Jump',
        'skill_law': 'Law',
        'skill_libraryUse': 'Library Use',
        'skill_listen': 'Listen',
        'skill_locksmith': 'Locksmith',
        'skill_martialArts': 'Martial Arts',
        'skill_mechanicalRepair': 'Mechanical Repair',
        'skill_medicine': 'Medicine',
        'skill_naturalHistory': 'Natural History',
        'skill_naturalWorld': 'Natural World',
        'skill_navigate': 'Navigate',
        'skill_occult': 'Occult',
        'skill_operateHeavyMachine': 'Operate Heavy Machinery',
        'skill_operateHeavyMachinery': 'Operate Heavy Machinery',
        'skill_ownLanguage': 'Own Language',
        'skill_persuade': 'Persuade',
        'skill_pharmacy': 'Pharmacy',
        'skill_photography': 'Photography',
        'skill_physics': 'Physics',
        'skill_pilot': 'Pilot',
        'skill_pilotBalloon': 'Pilot Balloon',
        'skill_pilotBoat': 'Pilot Boat',
        'skill_psychology': 'Psychology',
        'skill_psychoanalysis': 'Psychoanalysis',
        'skill_ride': 'Ride',
        'skill_rifle': 'Firearms (Rifle/Shotgun)',
        'skill_science': 'Science',
        'skill_sleightOfHand': 'Sleight of Hand',
        'skill_sneak': 'Sneak',
        'skill_spotHidden': 'Spot Hidden',
        'skill_stealth': 'Stealth',
        'skill_survival': 'Survival',
        'skill_swim': 'Swim',
        'skill_throw': 'Throw',
        'skill_track': 'Track',
        'skill_languageOther': 'Language (Other)',
        'skill_languageOwn': 'Own Language'
    };
}

// Open export modal
function openExportTextModal() {
    const modal = document.getElementById('exportTextModal');
    const textarea = document.getElementById('exportTextArea');
    const formatSelect = document.getElementById('exportFormatSelect');

    if (!modal || !textarea) return;

    // Auto-select format based on current sheet system
    if (formatSelect) {
        const is4E = document.body.classList.contains('system-coc-4e');
        const is7E = document.body.classList.contains('system-coc-7e-1920') ||
                     document.body.classList.contains('system-coc-7e-modern');
        const is1990s = document.body.classList.contains('system-coc-1990s');

        if (is4E) {
            formatSelect.value = '4e';
        } else if (is7E) {
            formatSelect.value = '7e';
        } else if (is1990s) {
            formatSelect.value = '1990s';
        }
    }

    // Generate export text
    const format = formatSelect?.value || '4e';
    const exportText = exportCharacterToText(format);
    textarea.value = exportText;

    // Show modal
    modal.style.display = 'flex';

    // Update on format change
    if (formatSelect) {
        formatSelect.onchange = () => {
            textarea.value = exportCharacterToText(formatSelect.value);
        };
    }
}

// Close export modal
function closeExportTextModal() {
    const modal = document.getElementById('exportTextModal');
    if (modal) {
        modal.style.display = 'none';
    }
}

// Copy export text to clipboard
function copyExportText() {
    const textarea = document.getElementById('exportTextArea');
    if (!textarea) return;

    textarea.select();
    document.execCommand('copy');

    // Show feedback
    if (typeof showCustomAlert === 'function') {
        showCustomAlert('Text copied to clipboard!', {
            title: 'Copied',
            type: 'success',
            icon: '📋'
        });
    }
}

// Initialize export modal event listeners
function initExportTextListeners() {
    const exportBtn = document.getElementById('exportTextBtn');
    const closeBtn = document.getElementById('closeExportTextModal');
    const closeBtn2 = document.getElementById('closeExportBtn');
    const copyBtn = document.getElementById('copyExportBtn');
    const modal = document.getElementById('exportTextModal');

    if (exportBtn) {
        exportBtn.addEventListener('click', openExportTextModal);
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', closeExportTextModal);
    }

    if (closeBtn2) {
        closeBtn2.addEventListener('click', closeExportTextModal);
    }

    if (copyBtn) {
        copyBtn.addEventListener('click', copyExportText);
    }

    // Close on overlay click
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                closeExportTextModal();
            }
        });
    }
}

// Initialize on DOM ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initExportTextListeners);
} else {
    initExportTextListeners();
}


// Expose functions to window for global access
// Damage helpers
window.substituteDamageBonus = substituteDamageBonus;

// Text Import
window.createNewCharacterSilent = createNewCharacterSilent;
window.evaluateDiceExpression = evaluateDiceExpression;
window.isDiceExpression = isDiceExpression;
window.parseMonsterText = parseMonsterText;
window.parseCharacterText = parseCharacterText;
window.previewImport = previewImport;
window.confirmImport = confirmImport;
window.openImportTextModal = openImportTextModal;
window.closeImportTextModal = closeImportTextModal;

// Text Export
window.exportCharacterToText = exportCharacterToText;
window.exportInvestigatorToText = exportInvestigatorToText;
window.exportMonsterToText = exportMonsterToText;
window.openExportTextModal = openExportTextModal;
window.closeExportTextModal = closeExportTextModal;
window.copyExportText = copyExportText;

// Chat
window.sendChatMessage = sendChatMessage;
window.displayChatMessage = displayChatMessage;
window.parseChatMessages = parseChatMessages;
window.checkForIncomingMessages = checkForIncomingMessages;
window.showChatMessagePopup = showChatMessagePopup;
window.showChatNotification = showChatNotification;
window.repositionNotifications = repositionNotifications;
window.fetchOnlineUsers = fetchOnlineUsers;
window.parseAndDisplayOnlineUsers = parseAndDisplayOnlineUsers;
window.chatUsernameMap = chatUsernameMap;
window.isKeeperChatIdentity = isKeeperChatIdentity;
window.getChatParticipantDisplayName = getChatParticipantDisplayName;
window.getChatRecipientTargetSession = getChatRecipientTargetSession;
window.chatSenderLabel = chatSenderLabel;
window.lookupWhoLoginUsername = lookupWhoLoginUsername;
window.buildSelfSessionNameSet = buildSelfSessionNameSet;
window.isSelfSessionName = isSelfSessionName;
window.shouldHideRecipientWhenInactive = shouldHideRecipientWhenInactive;
window.VellumChatAttachments = Object.freeze({
    queueFiles: function(files) {
        var added = 0;
        Array.prototype.slice.call(files || []).forEach(function(file) {
            if (queueChatAttachmentFile(file)) added++;
        });
        if (added) renderChatAttachmentQueue();
        return added;
    },
    getPendingCount: function() {
        return chatPendingAttachments.length;
    },
    clearPending: function() {
        chatPendingAttachments.splice(0, chatPendingAttachments.length);
        renderChatAttachmentQueue();
    }
});

// Dice Log
window.clearDiceLog = clearDiceLog;
window.clearServerLog = clearServerLog;
// loadRollHistory is now defined exclusively in player-rolls.js
window.toggleRawCommand = toggleRawCommand;

// Notifications
window.showSkillRollNotification = showSkillRollNotification;
window.rollForExperience = rollForExperience;
window.handleXPFailure = handleXPFailure;
window.showExperienceNotification = showExperienceNotification;
window.showWeaponAttackNotification = showWeaponAttackNotification;
window.showDamageNotification = showDamageNotification;
window.showStatRollNotification = showStatRollNotification;

// Click to Roll
window.addClickToRollOnSkills = addClickToRollOnSkills;
window.addClickToRollOnWeapons = addClickToRollOnWeapons;
window.addDerivedStatRolls = addDerivedStatRolls;
window.addCharacteristicRolls = addCharacteristicRolls;
window.addMonsterSheetRolls = addMonsterSheetRolls;

// Character Management
window.getAllCharacters = getAllCharacters;
window.saveAllCharacters = saveAllCharacters;
window.getCurrentCharacterID = getCurrentCharacterID;
window.setCurrentCharacterID = setCurrentCharacterID;
window.generateCharacterID = generateCharacterID;
window.getCharacterNameFromForm = getCharacterNameFromForm;
window.isMonsterSheetActive = isMonsterSheetActive;
window.generateUniqueMonsterName = generateUniqueMonsterName;
window.updateNewCharacterMenuText = updateNewCharacterMenuText;
window.generateUniqueCharacterName = generateUniqueCharacterName;
window.createNewCharacter = createNewCharacter;
window.saveCurrentCharacter = saveCurrentCharacter;
window.loadCharacter = loadCharacter;
window.deleteCurrentCharacter = deleteCurrentCharacter;
window.updateCharacterSelect = updateCharacterSelect;
window.updateCharacterNameDatalist = updateCharacterNameDatalist;
window.handleCharacterSelectChange = handleCharacterSelectChange;
// saveCharacterSet and loadCharacterSet functionality is now integrated into saveCharacterToFile and loadCharacterFromFile
window.migrateLegacyCharacter = migrateLegacyCharacter;
window.filterMonsterData = filterMonsterData;
window.saveCharacterToFile = saveCharacterToFile;
window.saveCharacterToFileAs = function() { return saveCharacterToFile(true); };
window.loadCharacterFromFile = loadCharacterFromFile;

})();


