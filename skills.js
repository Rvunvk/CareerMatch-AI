/* =========================
   SKILL DETECTION
   Kept in its own file so it can be tested without starting the server.
========================= */

const skillsDatabase = [
    "JavaScript", "Python", "Java", "C", "C++", "HTML", "CSS", "React",
    "Node.js", "Express", "MongoDB", "MySQL", "SQL", "Git", "GitHub", "AWS",
    "Machine Learning", "Deep Learning", "Data Analysis",
    "Artificial Intelligence", "Communication", "Leadership",
    "Problem Solving", "Teamwork", "Excel", "Power BI", "Figma", "PHP",
    "Django", "Flask", "TypeScript"
];

// Other ways people write a skill on a resume (all matched case-insensitively)
const skillAliases = {
    "JavaScript": ["javascript", "ecmascript", "es6"],
    "Node.js": ["node.js", "nodejs", "node js"],
    "React": ["react", "reactjs", "react.js", "react js"],
    "MongoDB": ["mongodb", "mongo db"],
    "MySQL": ["mysql", "my sql"],
    "HTML": ["html", "html5"],
    "CSS": ["css", "css3"],
    "Power BI": ["power bi", "powerbi", "power-bi"],
    "Machine Learning": ["machine learning", "machine-learning"],
    "Deep Learning": ["deep learning", "deep-learning"],
    "Data Analysis": ["data analysis", "data analytics"],
    "Problem Solving": ["problem solving", "problem-solving"],
    "Teamwork": ["teamwork", "team work", "team-work"],
    "AWS": ["aws", "amazon web services"],
    "C++": ["c++", "cpp"]
};

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Where a short, ambiguous skill may appear: after a list delimiter or a
// connecting word, and before a list delimiter, the end of a line or a period.
const BEFORE_LIST_ITEM = String.raw`(?:^|[,/|•·:;(\-–]\s*|\b(?:in|and|with|using|of|including)\s+)`;
const AFTER_LIST_ITEM = String.raw`(?=\s*(?:$|[,/|•·;)\-–]|\.(?:\s|$))|\s+(?:programming|language|and)\b)`;

// "C", "Excel" and "Express" are also ordinary words or letters, so they get
// stricter, case-sensitive rules instead of the default matcher.
const specialMatchers = {
    "C": [new RegExp(`${BEFORE_LIST_ITEM}C${AFTER_LIST_ITEM}`, "m")],
    "Excel": [
        /(?<![A-Za-z0-9+#.])Excel(?![A-Za-z0-9+#])(?!\.[A-Za-z0-9])(?!\s+(?:at|in|under|through|during)\b)/,
        /\b(?:microsoft|ms)\s+excel\b/i
    ],
    "Express": [
        new RegExp(`${BEFORE_LIST_ITEM}Express${AFTER_LIST_ITEM}`, "m"),
        /(?<![a-z0-9+#.])(?:express\.js|expressjs|express js)(?![a-z0-9+#])/i
    ]
};

function buildMatchers(skill) {
    if (specialMatchers[skill]) {
        return specialMatchers[skill];
    }

    const names = skillAliases[skill] || [skill.toLowerCase()];
    const alternatives = names.map(escapeRegex).join("|");

    // Not part of a longer word, and a trailing period is fine ("Python.")
    // unless it continues into a domain or file name ("github.com").
    return [
        new RegExp(
            `(?<![a-z0-9+#.])(?:${alternatives})(?![a-z0-9+#])(?!\\.[a-z0-9])`,
            "i"
        )
    ];
}

const matchersBySkill = new Map(
    skillsDatabase.map(skill => [skill, buildMatchers(skill)])
);

function identifySkills(text) {
    const cleanText = String(text || "")
        .replace(/[\u00a0\u200b\u200c\u200d\ufeff]/g, " ");

    return skillsDatabase.filter(skill =>
        matchersBySkill.get(skill).some(pattern => pattern.test(cleanText))
    );
}

module.exports = { skillsDatabase, identifySkills };
