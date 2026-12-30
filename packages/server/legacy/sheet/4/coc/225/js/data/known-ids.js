// Standard Element IDs for Call of Cthulhu Sheets
// Arranged by type for autocomplete suggestions

const KNOWN_IDS = {
    // Text fields (stats, bio, skills)
    text: [
        // Bio
        "name", "playerName", "occupation", "age", "sex", "residence", "birthplace",
        "drive", "ideology", "importantPeople", "meaningfulLocations", "treasuredPossessions", "traits", "injuries", "scars", "phobias", "manias",
        "gear", "cash", "spendingLevel", "assets",

        // Characteristic Stats
        "str", "str_half", "str_fifth",
        "dex", "dex_half", "dex_fifth",
        "int", "int_half", "int_fifth",
        "con", "con_half", "con_fifth",
        "app", "app_half", "app_fifth",
        "pow", "pow_half", "pow_fifth",
        "siz", "siz_half", "siz_fifth",
        "edu", "edu_half", "edu_fifth",

        // Calculated/Derived
        "move", "build", "damageBonus",
        "maxHp", "maxMp", "maxSan", "startSan",
        "dodge_dup", "dodge_dup_half", "dodge_dup_fifth",
        "luck", "luck_half", "luck_fifth",

        // Combat
        "brawl_damage", "gun_damage"
    ],

    // Checkboxes (health states, improvements, tracking)
    checkbox: [
        // Status
        "check_MajorWound", "check_Dying", "check_Unconscious",
        "check_TempInsane", "check_IndefInsane",

        // Movement Adjustment
        "check_MoveP1", "check_MoveM1",

        // Skill Improvement Checks use pattern check_Skill_[SkillName]
        "check_Skill_Accounting", "check_Skill_Anthropology", "check_Skill_Appraise", "check_Skill_Archaeology",
        "check_Skill_Art_Craft", "check_Skill_Charm", "check_Skill_Climb", "check_Skill_Credit Rating",
        "check_Skill_Cthulhu Mythos", "check_Skill_Disguise", "check_Skill_Dodge", "check_Skill_Drive Auto",
        "check_Skill_Elec Repair", "check_Skill_Fast Talk", "check_Skill_Fighting (Brawl)", "check_Skill_Firearms (Handgun)",
        "check_Skill_Firearms (Rifle/Shotgun)", "check_Skill_First Aid", "check_Skill_History", "check_Skill_Intimidate",
        "check_Skill_Jump", "check_Skill_Language (Own)", "check_Skill_Language (Other)", "check_Skill_Law",
        "check_Skill_Library Use", "check_Skill_Listen", "check_Skill_Locksmith", "check_Skill_Mech Repair",
        "check_Skill_Medicine", "check_Skill_Natural World", "check_Skill_Navigate", "check_Skill_Occult",
        "check_Skill_Op Hv Machine", "check_Skill_Persuade", "check_Skill_Pilot", "check_Skill_Psychology",
        "check_Skill_Psychoanalysis", "check_Skill_Ride", "check_Skill_Science", "check_Skill_Sleight of Hand",
        "check_Skill_Spot Hidden", "check_Skill_Stealth", "check_Skill_Survival", "check_Skill_Swim",
        "check_Skill_Throw", "check_Skill_Track"
    ],

    // Labels/Other
    label: [
        "label_HP", "label_MP", "label_SAN", "label_Luck",
        "label_Dying", "label_Unconscious", "label_MajorWound",
        "label_TempInsane", "label_IndefInsane"
    ]
};

// Make available globally
window.KNOWN_IDS = KNOWN_IDS;
