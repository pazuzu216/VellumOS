
/**
 * Base Ruleset Interface
 * All game system rulesets must extend this class or implement this interface.
 */
class BaseRuleset {
    constructor() {
        if (this.constructor === BaseRuleset) {
            throw new Error("BaseRuleset is an abstract class and cannot be instantiated directly.");
        }
    }

    /**
     * Get the name of the ruleset.
     * @returns {string} e.g. "Call of Cthulhu 4th Edition"
     */
    getName() {
        throw new Error("Method 'getName()' must be implemented.");
    }

    /**
     * Get the version code of the ruleset.
     * @returns {string} e.g. "coc-4e"
     */
    getCode() {
        throw new Error("Method 'getCode()' must be implemented.");
    }

    /**
     * Get the mapping of skills and their base values.
     * @returns {Object} Key-value pair of skill names and base values (number or formula string)
     */
    getSkillMap() {
        throw new Error("Method 'getSkillMap()' must be implemented.");
    }

    /**
     * Calculate derived statistics based on primary characteristics.
     * @param {Object} stats - Object containing primary stats (STR, DEX, etc.)
     * @returns {Object} Object containing derived stats (Idea, Luck, etc.)
     */
    calculateDerivedStats(stats) {
        throw new Error("Method 'calculateDerivedStats()' must be implemented.");
    }

    /**
     * Calculate damage bonus based on STR and SIZ.
     * @param {Object} stats - Object containing STR and SIZ
     * @returns {string} Damage bonus string (e.g., "+1D4")
     */
    calculateDamageBonus(stats) {
        throw new Error("Method 'calculateDamageBonus()' must be implemented.");
    }

    /**
     * Get list of all available skills for this ruleset.
     * @returns {string[]} Array of skill names
     */
    getSkillList() {
        throw new Error("Method 'getSkillList()' must be implemented.");
    }

    /**
     * Get the base chance for a specific skill.
     * @param {string} skillName
     * @returns {number|string} Base chance value (number) or formula (string like "DEX*2")
     */
    getSkillBaseChance(skillName) {
        throw new Error("Method 'getSkillBaseChance()' must be implemented.");
    }

    /**
     * Get the HTML description/help text for a stat or skill.
     * @param {string} name - The name of the stat or skill (e.g., "Library Use" or "stat_SAN")
     * @returns {string} HTML content
     */
    getSkillDescription(name) {
        // Return empty string if not found, rather than throwing
        return "";
    }

    /**
     * Initialize any ruleset-specific event listeners or UI elements.
     */
    initialize() {
        // Optional override
    }
}

// Make accessible globally
window.BaseRuleset = BaseRuleset;
