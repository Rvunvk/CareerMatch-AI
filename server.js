const express = require("express");
const multer = require("multer");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const mammoth = require("mammoth");
const { identifySkills } = require("./skills");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: "100kb" }));

// The frontend lives in ./public and is served from the same port as the API,
// so open http://localhost:5000 (no Live Server needed).
const publicDirectory = path.join(__dirname, "public");
app.use(express.static(publicDirectory));

// Uploaded resumes are only kept while they are being analysed
const uploadDirectory = path.join(__dirname, "uploads");

if (!fs.existsSync(uploadDirectory)) {
    fs.mkdirSync(uploadDirectory);
}

/* =========================
   RESUME HISTORY STORE
========================= */

const historyFilePath = path.join(__dirname, "resume-history.json");

function loadResumeHistory() {
    if (!fs.existsSync(historyFilePath)) {
        return {};
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(historyFilePath, "utf8"));
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
        console.error("Failed to read resume history:", err);
        return {};
    }
}

// Write to a temp file and rename, so a crash can never leave half a file
function saveResumeHistory(historyObj) {
    const tempPath = historyFilePath + ".tmp";
    fs.writeFileSync(tempPath, JSON.stringify(historyObj, null, 2), "utf8");
    fs.renameSync(tempPath, historyFilePath);
}

// Load -> change -> save in one synchronous step, so two requests can never
// overwrite each other with stale data. Never await inside the mutator.
function updateHistory(mutator) {
    const history = loadResumeHistory();
    const result = mutator(history);
    saveResumeHistory(history);
    return result;
}

function getOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}

function computeFileHash(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function generateResumeId(hashHex) {
    return `res_${Date.now()}_${hashHex.slice(0, 8)}${crypto.randomBytes(2).toString("hex")}`;
}

/* =========================
   OWNERSHIP
   Each browser creates a random token and sends it as X-Owner-Token. Only a
   hash of it is stored, and a resume is only visible to the token that owns it.
========================= */

function requireOwner(req, res, next) {
    const token = req.get("X-Owner-Token") || "";

    if (!/^[a-f0-9]{32,128}$/i.test(token)) {
        return res.status(401).json({ message: "Missing or invalid owner token." });
    }

    req.ownerHash = crypto.createHash("sha256").update(token).digest("hex");
    next();
}

// Never send the file hash, owner hash, or stored text to the browser.
// Career paths and jobs are recalculated so catalog edits apply to old resumes.
function publicRecord(record) {
    const { contentHash, ownerHash, extractedText, latestFilename, ...rest } = record;
    const skills = Array.isArray(record.skills) ? record.skills : [];

    return {
        ...rest,
        careerPaths: computeCareerGuidance(skills),
        jobs: computeJobMatches(skills)
    };
}

/* =========================
   FILE UPLOAD
========================= */

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDirectory),

    filename: (req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        cb(null, crypto.randomBytes(8).toString("hex") + extension);
    }
});

const allowedTypes = {
    ".pdf": ["application/pdf"],
    // Some systems send DOCX as octet-stream, so the real check is the file signature below
    ".docx": [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/octet-stream"
    ]
};

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },

    fileFilter: (req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        const mimeTypes = getOwn(allowedTypes, extension);

        if (mimeTypes && mimeTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            const error = new Error("Only PDF and DOCX files are allowed.");
            error.status = 400;
            cb(error);
        }
    }
});

// PDFs start with "%PDF-", DOCX files are ZIP archives that start with "PK\x03\x04"
function hasValidSignature(filePath, extension) {
    const buffer = Buffer.alloc(5);
    const fileDescriptor = fs.openSync(filePath, "r");

    try {
        fs.readSync(fileDescriptor, buffer, 0, 5, 0);
    } finally {
        fs.closeSync(fileDescriptor);
    }

    if (extension === ".pdf") {
        return buffer.toString("latin1") === "%PDF-";
    }
    if (extension === ".docx") {
        return buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
    }
    return false;
}

/* =========================
   TEXT EXTRACTION
========================= */

// pdfjs-dist ships as an ES module; import() works on every Node version
let pdfjsPromise;
function getPdfjs() {
    if (!pdfjsPromise) {
        pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
    }
    return pdfjsPromise;
}

async function extractPDF(filePath) {
    const pdfjsLib = await getPdfjs();
    const data = new Uint8Array(fs.readFileSync(filePath));

    const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise;

    let fullText = "";

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();

        fullText += content.items.map(item => item.str || "").join(" ") + "\n";
    }

    return fullText;
}

async function extractDOCX(filePath) {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value;
}


/* =========================
   CAREER PATHS, GUIDANCE, ROADMAP & JOB HELPERS
========================= */

const careerPathsData = [
    {
        id: "frontend-engineer",
        title: "Frontend Developer",
        category: "Technology",
        summary: "Build interactive, responsive user interfaces and web experiences.",
        requiredSkills: ["HTML", "CSS", "JavaScript", "React", "TypeScript", "Git"],
        supportingSkills: ["Figma", "Problem Solving", "Communication"]
    },
    {
        id: "backend-engineer",
        title: "Backend Developer",
        category: "Technology",
        summary: "Design APIs, server logic, authentication, and databases behind web apps.",
        requiredSkills: ["JavaScript", "Node.js", "Express", "SQL", "MongoDB", "Git"],
        supportingSkills: ["Python", "MySQL", "AWS", "Problem Solving"]
    },
    {
        id: "fullstack-engineer",
        title: "Full-Stack Developer",
        category: "Technology",
        summary: "Work across both client-side interfaces and server/database architecture.",
        requiredSkills: ["HTML", "CSS", "JavaScript", "React", "Node.js", "SQL", "Git"],
        supportingSkills: ["Express", "MongoDB", "TypeScript", "Problem Solving"]
    },
    {
        id: "data-analyst",
        title: "Data Analyst",
        category: "Data Science",
        summary: "Turn raw datasets into charts, dashboards, and actionable business insights.",
        requiredSkills: ["Python", "SQL", "Data Analysis", "Excel", "Power BI"],
        supportingSkills: ["MySQL", "Problem Solving", "Communication"]
    },
    {
        id: "ai-ml-engineer",
        title: "AI / Machine Learning Engineer",
        category: "Data Science",
        summary: "Train predictive models and intelligent applications using data and algorithms.",
        requiredSkills: ["Python", "Machine Learning", "Data Analysis", "Artificial Intelligence", "Deep Learning"],
        supportingSkills: ["SQL", "Git", "Problem Solving"]
    },
    {
        id: "software-engineer",
        title: "Software Engineer",
        category: "Technology",
        summary: "Develop reliable applications, algorithms, and core software systems.",
        requiredSkills: ["Problem Solving", "Git", "GitHub", "JavaScript", "Python", "Java"],
        supportingSkills: ["C", "C++", "SQL", "Teamwork", "Communication"]
    },
    {
        id: "ui-ux-product-designer",
        title: "UI / UX & Product Designer",
        category: "Design",
        summary: "Shape intuitive user flows, wireframes, visual systems, and front-end prototypes.",
        requiredSkills: ["Figma", "HTML", "CSS", "Communication", "Teamwork"],
        supportingSkills: ["JavaScript", "React", "Problem Solving"]
    }
];

function buildSuitabilityReason(careerTitle, matchedCore, matchedSupport, missingCore) {
    if (matchedCore.length > 0 && matchedSupport.length > 0) {
        return `Strong alignment with ${careerTitle} because your resume already includes core skills (${matchedCore.join(", ")}) along with helpful strengths (${matchedSupport.join(", ")}).`;
    }
    if (matchedCore.length > 0) {
        const nextHint = missingCore.length
            ? ` Focusing on ${missingCore.slice(0, 2).join(" and ")} next will round out your core readiness.`
            : " You already cover all core skills for this path.";
        return `Your detected skills in ${matchedCore.join(", ")} form a solid foundation for ${careerTitle}.${nextHint}`;
    }
    if (matchedSupport.length > 0) {
        return `Your strengths in ${matchedSupport.join(", ")} translate well into ${careerTitle}, though you will need to build core skills like ${missingCore.slice(0, 3).join(", ")}.`;
    }
    return `${careerTitle} is an aspirational path that would require starting with foundational skills such as ${missingCore.slice(0, 3).join(", ")}.`;
}

function computeCareerGuidance(skills) {
    const userSkills = skills.map(s => String(s).toLowerCase());

    const recommendations = careerPathsData.map(career => {
        const matchedCore = career.requiredSkills.filter(skill =>
            userSkills.includes(skill.toLowerCase())
        );

        const missingCore = career.requiredSkills.filter(skill =>
            !userSkills.includes(skill.toLowerCase())
        );

        const matchedSupport = (career.supportingSkills || []).filter(skill =>
            userSkills.includes(skill.toLowerCase())
        );

        const coreRatio = career.requiredSkills.length
            ? matchedCore.length / career.requiredSkills.length
            : 0;

        const supportRatio = career.supportingSkills && career.supportingSkills.length
            ? matchedSupport.length / career.supportingSkills.length
            : 0;

        const compatibilityPercentage = Math.min(
            100,
            Math.round(coreRatio * 85 + supportRatio * 15)
        );

        const reason = buildSuitabilityReason(
            career.title,
            matchedCore,
            matchedSupport,
            missingCore
        );

        return {
            id: career.id,
            title: career.title,
            category: career.category,
            summary: career.summary,
            compatibilityPercentage,
            matchedSkills: matchedCore,
            missingSkills: missingCore,
            supportingMatchedSkills: matchedSupport,
            requiredSkills: career.requiredSkills,
            reason
        };
    });

    recommendations.sort((a, b) => b.compatibilityPercentage - a.compatibilityPercentage);
    return recommendations;
}

const skillLearningCatalog = {
    "HTML": {
        level: "Beginner",
        resourceTitle: "MDN HTML Structuring Content Guide",
        platform: "MDN Web Docs",
        url: "https://developer.mozilla.org/en-US/docs/Learn/HTML"
    },
    "CSS": {
        level: "Beginner",
        resourceTitle: "web.dev Learn CSS",
        platform: "Google web.dev",
        url: "https://web.dev/learn/css"
    },
    "JavaScript": {
        level: "Beginner",
        resourceTitle: "The Modern JavaScript Tutorial",
        platform: "JavaScript.info",
        url: "https://javascript.info/"
    },
    "Git": {
        level: "Beginner",
        resourceTitle: "Git Handbook & Branching Basics",
        platform: "GitHub Docs",
        url: "https://docs.github.com/en/get-started/using-git"
    },
    "GitHub": {
        level: "Beginner",
        resourceTitle: "GitHub Skills Interactive Courses",
        platform: "GitHub",
        url: "https://skills.github.com/"
    },
    "Python": {
        level: "Beginner",
        resourceTitle: "Python Official Tutorial",
        platform: "Python.org",
        url: "https://docs.python.org/3/tutorial/"
    },
    "SQL": {
        level: "Beginner",
        resourceTitle: "SQLBolt Interactive SQL Lessons",
        platform: "SQLBolt",
        url: "https://sqlbolt.com/"
    },
    "Excel": {
        level: "Beginner",
        resourceTitle: "Microsoft Excel Help & Learning",
        platform: "Microsoft Support",
        url: "https://support.microsoft.com/en-us/excel"
    },
    "Figma": {
        level: "Beginner",
        resourceTitle: "Figma for Beginners Course",
        platform: "Figma Help Center",
        url: "https://help.figma.com/"
    },
    "Communication": {
        level: "Beginner",
        resourceTitle: "Technical Writing & Presentation Basics",
        platform: "Google Technical Writing",
        url: "https://developers.google.com/tech-writing"
    },
    "Teamwork": {
        level: "Beginner",
        resourceTitle: "Agile & Collaborative Workflows Guide",
        platform: "Atlassian Agile Coach",
        url: "https://www.atlassian.com/agile"
    },
    "Problem Solving": {
        level: "Beginner",
        resourceTitle: "CS50 Problem Solving & Algorithms Intro",
        platform: "Harvard CS50",
        url: "https://cs50.harvard.edu/x/"
    },
    "React": {
        level: "Intermediate",
        resourceTitle: "React Official Quick Start & Hooks",
        platform: "React.dev",
        url: "https://react.dev/learn"
    },
    "Node.js": {
        level: "Intermediate",
        resourceTitle: "Node.js Guides & API Fundamentals",
        platform: "Node.js Docs",
        url: "https://nodejs.org/en/learn"
    },
    "Express": {
        level: "Intermediate",
        resourceTitle: "Express Routing & Middleware Guide",
        platform: "Expressjs.com",
        url: "https://expressjs.com/en/guide/routing.html"
    },
    "MongoDB": {
        level: "Intermediate",
        resourceTitle: "MongoDB Data Modeling & CRUD Docs",
        platform: "MongoDB University",
        url: "https://www.mongodb.com/docs/"
    },
    "Data Analysis": {
        level: "Intermediate",
        resourceTitle: "Pandas & Exploratory Data Analysis Guide",
        platform: "Pandas Docs",
        url: "https://pandas.pydata.org/docs/getting_started/index.html"
    },
    "Power BI": {
        level: "Intermediate",
        resourceTitle: "Microsoft Power BI Guided Learning",
        platform: "Microsoft Learn",
        url: "https://learn.microsoft.com/en-us/power-bi/"
    },
    "Java": {
        level: "Intermediate",
        resourceTitle: "Java Dev Tutorials & OOP Foundations",
        platform: "Oracle Java Docs",
        url: "https://dev.java/learn/"
    },
    "TypeScript": {
        level: "Advanced",
        resourceTitle: "TypeScript Handbook for JavaScript Devs",
        platform: "TypeScriptlang.org",
        url: "https://www.typescriptlang.org/docs/handbook/intro.html"
    },
    "Machine Learning": {
        level: "Advanced",
        resourceTitle: "Scikit-Learn User Guide & Model Evaluation",
        platform: "Scikit-Learn",
        url: "https://scikit-learn.org/stable/user_guide.html"
    },
    "Deep Learning": {
        level: "Advanced",
        resourceTitle: "PyTorch Deep Learning 60-Minute Blitz",
        platform: "PyTorch Tutorials",
        url: "https://pytorch.org/tutorials/beginner/deep_learning_60min_blitz.html"
    },
    "Artificial Intelligence": {
        level: "Advanced",
        resourceTitle: "Elements of AI & Applied ML Foundations",
        platform: "University of Helsinki / MOOC",
        url: "https://www.elementsofai.com/"
    },
    "AWS": {
        level: "Advanced",
        resourceTitle: "AWS Cloud Essentials & Architecture",
        platform: "AWS Skill Builder",
        url: "https://skillbuilder.aws/"
    }
};

function getSkillEntry(skillName, fallbackLevel = "Intermediate") {
    const entry = skillLearningCatalog[skillName];
    if (entry) {
        return {
            skill: skillName,
            level: entry.level,
            resourceTitle: entry.resourceTitle,
            platform: entry.platform,
            url: entry.url
        };
    }
    return {
        skill: skillName,
        level: fallbackLevel,
        resourceTitle: `${skillName} Official Documentation & Practice`,
        platform: "MDN / Developer Docs",
        url: "https://developer.mozilla.org/"
    };
}

function computeSkillRoadmap(careerId, skills) {
    const career = careerPathsData.find(c => c.id === careerId) || careerPathsData[0];
    const userSkillsLower = skills.map(s => String(s).toLowerCase());

    const allCareerSkills = Array.from(
        new Set([...career.requiredSkills, ...(career.supportingSkills || [])])
    );

    const missingSkills = allCareerSkills.filter(
        skill => !userSkillsLower.includes(skill.toLowerCase())
    );

    const existingCareerSkills = allCareerSkills.filter(
        skill => userSkillsLower.includes(skill.toLowerCase())
    );

    const levels = {
        Beginner: [],
        Intermediate: [],
        Advanced: []
    };

    allCareerSkills.forEach((skill, idx) => {
        const defaultLevel =
            idx < 2 ? "Beginner" : idx < 5 ? "Intermediate" : "Advanced";
        const item = getSkillEntry(skill, defaultLevel);
        const isMissing = missingSkills.some(m => m.toLowerCase() === skill.toLowerCase());

        const enriched = {
            ...item,
            missing: isMissing
        };

        if (levels[enriched.level]) {
            levels[enriched.level].push(enriched);
        } else {
            levels.Intermediate.push(enriched);
        }
    });

    return {
        career: {
            id: career.id,
            title: career.title,
            category: career.category
        },
        existingSkills: existingCareerSkills,
        missingSkills,
        levels
    };
}

const jobs = [
    {
        id: 1,
        title: "Frontend Developer",
        company: "TechNova",
        location: "Remote",
        requiredSkills: ["HTML", "CSS", "JavaScript", "React", "Git"]
    },
    {
        id: 2,
        title: "Backend Developer",
        company: "CodeWorks",
        location: "Bengaluru",
        requiredSkills: ["JavaScript", "Node.js", "Express", "MongoDB", "Git"]
    },
    {
        id: 3,
        title: "Data Analyst",
        company: "Insight Labs",
        location: "Remote",
        requiredSkills: ["Python", "SQL", "Excel", "Power BI", "Data Analysis"]
    },
    {
        id: 4,
        title: "Python Developer",
        company: "ByteCraft",
        location: "Hyderabad",
        requiredSkills: ["Python", "Django", "SQL", "Git"]
    },
    {
        id: 5,
        title: "Machine Learning Intern",
        company: "NeuralPath",
        location: "Pune",
        requiredSkills: ["Python", "Machine Learning", "Data Analysis", "SQL"]
    }
];

function computeJobMatches(skills) {
    const userSkills = skills.map(skill => String(skill).toLowerCase());

    const matchedJobs = jobs.map(job => {
        const matchedSkills = job.requiredSkills.filter(skill =>
            userSkills.includes(skill.toLowerCase())
        );

        const missingSkills = job.requiredSkills.filter(skill =>
            !userSkills.includes(skill.toLowerCase())
        );

        const matchPercentage = Math.round(
            (matchedSkills.length / job.requiredSkills.length) * 100
        );

        return {
            ...job,
            matchedSkills,
            missingSkills,
            matchPercentage
        };
    });

    matchedJobs.sort((a, b) => b.matchPercentage - a.matchPercentage);
    return matchedJobs;
}



/* =========================
   REQUEST VALIDATION
========================= */

const APPLICATION_STATUSES = ["Applied", "Under Review", "Interview", "Rejected", "Offer Received"];

function isSkillsArray(skills) {
    return Array.isArray(skills) &&
        skills.length <= 100 &&
        skills.every(skill => typeof skill === "string" && skill.length <= 60);
}

function sanitizeCompletedSkills(input) {
    const cleaned = {};

    if (!input || typeof input !== "object") return cleaned;

    for (const career of careerPathsData) {
        const list = input[career.id];
        if (!Array.isArray(list)) continue;

        const allowed = new Set([...career.requiredSkills, ...(career.supportingSkills || [])]);
        cleaned[career.id] = [...new Set(list.filter(skill => allowed.has(skill)))];
    }

    return cleaned;
}

function sanitizeAppliedJobs(input) {
    const validIds = new Set(jobs.map(job => job.id));
    const ids = input.map(Number).filter(id => validIds.has(id));
    return [...new Set(ids)];
}

function sanitizeStatuses(input) {
    const cleaned = {};

    for (const job of jobs) {
        const status = input[job.id];
        if (APPLICATION_STATUSES.includes(status)) {
            cleaned[job.id] = status;
        }
    }

    return cleaned;
}


/* =========================
   ROUTES
========================= */

app.get("/api/health", (req, res) => {
    res.send("CareerMatch AI Backend is running!");
});

// List this browser's saved resumes
app.get("/api/resumes", requireOwner, (req, res) => {
    const history = loadResumeHistory();
    let claimedLegacy = false;

    // Resumes saved before ownership existed are handed to the first browser
    // that asks. Fine for local development; remove once they are claimed.
    Object.values(history).forEach(record => {
        if (!record.ownerHash) {
            record.ownerHash = req.ownerHash;
            claimedLegacy = true;
        }
    });

    if (claimedLegacy) {
        saveResumeHistory(history);
    }

    const list = Object.values(history)
        .filter(item => item.ownerHash === req.ownerHash)
        .map(item => ({
            resumeId: item.resumeId,
            originalName: item.originalName,
            uploadedAt: item.uploadedAt,
            lastAccessedAt: item.lastAccessedAt,
            skillsCount: Array.isArray(item.skills) ? item.skills.length : 0,
            selectedCareerId: item.selectedCareerId || ""
        }))
        .sort((a, b) =>
            new Date(b.lastAccessedAt || b.uploadedAt) - new Date(a.lastAccessedAt || a.uploadedAt)
        );

    res.json({ resumes: list });
});

// Retrieve one saved resume (read-only, so it never rewrites the file on page load)
app.get("/api/resumes/:resumeId", requireOwner, (req, res) => {
    const record = getOwn(loadResumeHistory(), req.params.resumeId);

    if (!record || record.ownerHash !== req.ownerHash) {
        return res.status(404).json({ message: "No saved resume found with that ID." });
    }

    res.json({ resumeId: record.resumeId, record: publicRecord(record) });
});

// Save selected career, completed roadmap skills, applied jobs and statuses
app.patch("/api/resumes/:resumeId/state", requireOwner, (req, res) => {
    const body = req.body || {};

    const updated = updateHistory(history => {
        const record = getOwn(history, req.params.resumeId);

        if (!record || record.ownerHash !== req.ownerHash) {
            return null;
        }

        if (typeof body.selectedCareerId === "string" &&
            careerPathsData.some(career => career.id === body.selectedCareerId)) {
            record.selectedCareerId = body.selectedCareerId;
        }
        if (body.completedSkillsByCareer && typeof body.completedSkillsByCareer === "object") {
            record.completedSkillsByCareer = sanitizeCompletedSkills(body.completedSkillsByCareer);
        }
        if (Array.isArray(body.appliedJobs)) {
            record.appliedJobs = sanitizeAppliedJobs(body.appliedJobs);
        }
        if (body.applicationStatuses && typeof body.applicationStatuses === "object") {
            record.applicationStatuses = sanitizeStatuses(body.applicationStatuses);
        }

        record.lastAccessedAt = new Date().toISOString();
        return record;
    });

    if (!updated) {
        return res.status(404).json({ message: "No saved resume found with that ID." });
    }

    res.json({ resumeId: updated.resumeId, record: publicRecord(updated) });
});

// Resume upload and analysis. The same file from the same browser returns the saved record.
app.post("/api/upload", requireOwner, upload.single("resume"), async (req, res) => {

    if (!req.file) {
        return res.status(400).json({ message: "Please upload a resume." });
    }

    const filePath = req.file.path;

    try {
        const extension = path.extname(req.file.originalname).toLowerCase();

        if (!hasValidSignature(filePath, extension)) {
            return res.status(400).json({
                message: "That file doesn't look like a real PDF or DOCX. Please upload the original file."
            });
        }

        const contentHash = computeFileHash(filePath);
        const nowIso = new Date().toISOString();

        const existing = Object.values(loadResumeHistory()).find(
            item => item.contentHash === contentHash && item.ownerHash === req.ownerHash
        );

        if (existing) {
            const touched = updateHistory(history => {
                const record = getOwn(history, existing.resumeId);
                if (record) record.lastAccessedAt = nowIso;
                return record || existing;
            });

            return res.json({
                message: `Saved resume recognised. Resume ID: ${touched.resumeId}`,
                resumeId: touched.resumeId,
                isReturningResume: true,
                skills: touched.skills,
                record: publicRecord(touched)
            });
        }

        const extractedText = extension === ".pdf"
            ? await extractPDF(filePath)
            : await extractDOCX(filePath);

        if (!extractedText.trim()) {
            return res.status(422).json({
                message: "No readable text found. Please upload a text-based PDF or DOCX resume."
            });
        }

        const detectedSkills = identifySkills(extractedText);
        const careerPaths = computeCareerGuidance(detectedSkills);
        const resumeId = generateResumeId(contentHash);

        // The resume text is not stored, only what was found in it
        const newRecord = {
            resumeId,
            contentHash,
            ownerHash: req.ownerHash,
            originalName: req.file.originalname,
            uploadedAt: nowIso,
            lastAccessedAt: nowIso,
            skills: detectedSkills,
            selectedCareerId: careerPaths.length > 0 ? careerPaths[0].id : "frontend-engineer",
            completedSkillsByCareer: {},
            appliedJobs: [],
            applicationStatuses: {}
        };

        updateHistory(history => {
            history[resumeId] = newRecord;
        });

        res.json({
            message: `Resume analysed. Resume ID: ${resumeId}`,
            resumeId,
            isReturningResume: false,
            skills: detectedSkills,
            record: publicRecord(newRecord)
        });

    } catch (error) {
        console.error("Resume analysis error:", error);
        res.status(500).json({ message: "Could not analyse the resume." });

    } finally {
        // The upload is no longer needed once its text has been read
        fs.promises.unlink(filePath).catch(() => {});
    }
});

app.post("/api/career-guidance", (req, res) => {
    const { skills } = req.body || {};

    if (!isSkillsArray(skills)) {
        return res.status(400).json({ message: "Please provide a skills array." });
    }

    res.json({ careerPaths: computeCareerGuidance(skills) });
});

app.post("/api/skill-improvement", (req, res) => {
    const { careerId, skills } = req.body || {};

    if (!isSkillsArray(skills)) {
        return res.status(400).json({ message: "Please provide a skills array." });
    }

    res.json(computeSkillRoadmap(careerId, skills));
});

app.post("/api/match", (req, res) => {
    const { skills } = req.body || {};

    if (!isSkillsArray(skills)) {
        return res.status(400).json({ message: "Please provide a skills array." });
    }

    res.json({ jobs: computeJobMatches(skills) });
});

app.get("/api/jobs", (req, res) => {
    res.json({ jobs });
});

// Unknown API routes
app.use("/api", (req, res) => {
    res.status(404).json({ message: "Not found." });
});

// Error handling
app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        const tooLarge = err.code === "LIMIT_FILE_SIZE";
        return res.status(tooLarge ? 413 : 400).json({
            message: tooLarge ? "File is too large. The maximum size is 5 MB." : err.message
        });
    }

    // Validation and body-parsing errors carry a 4xx status
    if (err.status && err.status < 500) {
        return res.status(err.status).json({ message: err.message });
    }

    console.error(err);
    res.status(500).json({ message: "Something went wrong on the server." });
});

// Start server
app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
