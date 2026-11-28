"use strict";

/* =========================
   SETTINGS & HELPERS
========================= */

// Served by Express (port 5000) or deployed: use relative URLs.
// Opened some other way (Live Server, file://): talk to the local backend.
const API_BASE =
    location.protocol !== "file:" && (location.port === "5000" || location.port === "")
        ? ""
        : "http://localhost:5000";

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".pdf", ".docx"];
const OWNER_TOKEN_KEY = "careerMatchOwnerToken";
const LAST_RESUME_KEY = "careerMatchLastResumeId";
const APPLICATION_STATUSES = ["Applied", "Under Review", "Interview", "Rejected", "Offer Received"];
const LEVELS_ORDER = ["Beginner", "Intermediate", "Advanced"];

const byId = id => document.getElementById(id);

// Anything that comes from the server or a filename is escaped before it goes into innerHTML
function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    }[character]));
}

function safeStorageGet(key) {
    try { return localStorage.getItem(key); } catch (err) { return null; }
}

function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (err) { /* storage blocked */ }
}

function safeStorageRemove(key) {
    try { localStorage.removeItem(key); } catch (err) { /* storage blocked */ }
}

// A random per-browser token. The server only keeps a hash of it and uses it
// so each browser can only see its own saved resumes.
let memoryToken = "";

function getOwnerToken() {
    const stored = safeStorageGet(OWNER_TOKEN_KEY);
    if (/^[a-f0-9]{32}$/.test(stored || "")) return stored;
    if (memoryToken) return memoryToken;

    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    memoryToken = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    safeStorageSet(OWNER_TOKEN_KEY, memoryToken);
    return memoryToken;
}

async function api(path, { method = "GET", body, formData } = {}) {
    const headers = { "X-Owner-Token": getOwnerToken() };
    let payload;

    if (formData) {
        payload = formData;
    } else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
    }

    const response = await fetch(API_BASE + path, { method, headers, body: payload });

    let data = null;
    try { data = await response.json(); } catch (err) { /* no JSON body */ }

    if (!response.ok) {
        const error = new Error((data && data.message) || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
    }

    return data;
}


/* =========================
   STATE
   The saved resume record from the server is the single source of truth.
========================= */

const state = {
    resume: null,        // record from the server (skills, selected career, applied jobs...)
    careerPaths: [],
    matchedJobs: [],
    roadmap: null,
    allJobs: []
};

let roadmapRequestId = 0;

const resumeInput = byId("resumeInput");
const fileName = byId("fileName");
const analyseButton = byId("analyseButton");
const analyseLabel = analyseButton.textContent.trim();
const uploadBox = document.querySelector(".upload-box");
const uploadStatus = byId("upload-status");
const resultsSection = byId("analysis-results");
const skillsContainer = byId("skills-container");
const activeResumeMeta = byId("active-resume-meta");
const careerGuidanceContainer = byId("career-guidance-container");
const roadmapCareerSelect = byId("roadmap-career-select");
const skillImprovementContent = byId("skill-improvement-content");
const savedResumeSelect = byId("savedResumeSelect");
const loadResumeByIdBtn = byId("loadResumeByIdBtn");
const jobsContainer = byId("jobs-container");
const applicationsContainer = byId("applications-container");
const jobSearch = byId("job-search");
const jobFilter = byId("job-filter");
const jobSort = byId("job-sort");

function setStatus(message) {
    uploadStatus.textContent = message;
}

function selectedCareerId() {
    return (state.resume && state.resume.selectedCareerId) ||
        (state.careerPaths[0] && state.careerPaths[0].id) ||
        "";
}

function appliedJobIds() {
    return state.resume && Array.isArray(state.resume.appliedJobs)
        ? state.resume.appliedJobs
        : [];
}

function isApplied(jobId) {
    return appliedJobIds().some(id => String(id) === String(jobId));
}

// Update the local copy straight away, then save it to the server
async function saveState(patch) {
    if (!state.resume) return;

    Object.assign(state.resume, patch);

    try {
        await api(`/api/resumes/${encodeURIComponent(state.resume.resumeId)}/state`, {
            method: "PATCH",
            body: patch
        });
    } catch (err) {
        console.error("Could not save changes:", err);
        setStatus("Your last change could not be saved. Check that the server is running.");
    }
}


/* =========================
   BACKGROUND DIMMING ON SCROLL
   Fading an overlay is far cheaper to animate than blurring a full-screen image.
========================= */

let scrollTicking = false;

function updateBackgroundDim() {
    const progress = Math.min(window.scrollY / 600, 1);
    document.documentElement.style.setProperty("--scroll-dim", progress.toFixed(3));
}

window.addEventListener("scroll", () => {
    if (scrollTicking) return;

    scrollTicking = true;
    requestAnimationFrame(() => {
        updateBackgroundDim();
        scrollTicking = false;
    });
}, { passive: true });

updateBackgroundDim();

// Dropping a file outside the upload box should not make the browser open it
window.addEventListener("dragover", event => event.preventDefault());
window.addEventListener("drop", event => event.preventDefault());


/* =========================
   FILE SELECTION (click or drag and drop)
========================= */

function validateFile(file) {
    const dotIndex = file.name.lastIndexOf(".");
    const extension = dotIndex >= 0 ? file.name.slice(dotIndex).toLowerCase() : "";

    if (!ALLOWED_EXTENSIONS.includes(extension)) {
        return "Please select a PDF or DOCX file.";
    }
    if (file.size > MAX_FILE_SIZE) {
        return "File size must be below 5 MB.";
    }
    return "";
}

function handleFileChosen(file) {
    if (!file) {
        fileName.textContent = "No file selected";
        analyseButton.disabled = true;
        return;
    }

    const problem = validateFile(file);

    if (problem) {
        setStatus(problem);
        resumeInput.value = "";
        fileName.textContent = "No file selected";
        analyseButton.disabled = true;
        return;
    }

    fileName.textContent = "Selected: " + file.name;
    analyseButton.disabled = false;
    setStatus("");
}

resumeInput.addEventListener("change", () => handleFileChosen(resumeInput.files[0]));

["dragenter", "dragover"].forEach(type => {
    uploadBox.addEventListener(type, event => {
        event.preventDefault();
        uploadBox.classList.add("is-dragover");
    });
});

["dragleave", "drop"].forEach(type => {
    uploadBox.addEventListener(type, () => uploadBox.classList.remove("is-dragover"));
});

uploadBox.addEventListener("drop", event => {
    event.preventDefault();

    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (!file) return;

    // Put the dropped file into the input so analysis works the same way
    resumeInput.files = event.dataTransfer.files;
    handleFileChosen(file);
});


/* =========================
   SAVED RESUMES
========================= */

async function refreshSavedResumes(selectedId = "") {
    try {
        const data = await api("/api/resumes");
        const list = Array.isArray(data.resumes) ? data.resumes : [];

        savedResumeSelect.replaceChildren(new Option("Select a saved resume...", ""));

        list.forEach(item => {
            const label = `${item.resumeId} (${item.originalName || "Resume"})`;
            savedResumeSelect.add(new Option(label, item.resumeId, false, item.resumeId === selectedId));
        });
    } catch (err) {
        console.error("Could not load saved resumes list:", err);
    }
}

loadResumeByIdBtn.addEventListener("click", async () => {
    const targetId = savedResumeSelect.value;

    if (!targetId) {
        setStatus("Please choose a saved resume first.");
        return;
    }

    try {
        loadResumeByIdBtn.disabled = true;
        setStatus(`Loading ${targetId}...`);

        const data = await api(`/api/resumes/${encodeURIComponent(targetId)}`);

        await hydrate(data.record, true);
        setStatus(`Loaded saved resume ${data.record.resumeId}.`);
        resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
        console.error("Load saved resume error:", err);
        setStatus("Could not load that resume: " + err.message);
    } finally {
        loadResumeByIdBtn.disabled = false;
    }
});


/* =========================
   SHOWING A RESUME
========================= */

function renderBanner(record, isReturning) {
    const uploadedLabel = record.uploadedAt ? new Date(record.uploadedAt).toLocaleString() : "";
    const details = [
        record.originalName || "Resume",
        isReturning ? "Restored saved resume" : "",
        uploadedLabel
    ].filter(Boolean).join(" · ");

    activeResumeMeta.innerHTML = `
        <span><strong>Resume ID:</strong> ${escapeHTML(record.resumeId)}</span>
        <small>${escapeHTML(details)}</small>
    `;
}

function renderSkills(skills) {
    skillsContainer.replaceChildren();

    if (skills.length === 0) {
        skillsContainer.textContent = "No skills detected.";
        return;
    }

    skills.forEach(skill => {
        const tag = document.createElement("span");
        tag.className = "skill-tag";
        tag.textContent = skill;
        skillsContainer.appendChild(tag);
    });
}

async function hydrate(record, isReturning = false) {
    state.resume = record;
    state.careerPaths = Array.isArray(record.careerPaths) ? record.careerPaths : [];
    state.matchedJobs = Array.isArray(record.jobs) ? record.jobs : [];

    if (!state.careerPaths.some(career => career.id === record.selectedCareerId) && state.careerPaths[0]) {
        state.resume.selectedCareerId = state.careerPaths[0].id;
    }

    safeStorageSet(LAST_RESUME_KEY, record.resumeId);

    resultsSection.hidden = false;

    renderBanner(record, isReturning);
    renderSkills(Array.isArray(record.skills) ? record.skills : []);
    renderCareerGuidance();
    populateRoadmapCareerDropdown();
    renderMatchedJobs();
    displayApplications();

    await Promise.all([
        loadSkillImprovement(selectedCareerId()),
        refreshSavedResumes(record.resumeId)
    ]);
}


/* =========================
   CAREER GUIDANCE
========================= */

async function selectCareer(careerId) {
    if (!state.resume) return;

    // Show the change immediately; saving happens in the background
    state.resume.selectedCareerId = careerId;
    renderCareerGuidance();
    populateRoadmapCareerDropdown();

    await Promise.all([
        saveState({ selectedCareerId: careerId }),
        loadSkillImprovement(careerId)
    ]);
}

function renderCareerGuidance() {
    careerGuidanceContainer.replaceChildren();

    if (!state.careerPaths.length) {
        careerGuidanceContainer.innerHTML = `
            <p class="empty-applications">No career recommendations available yet.</p>
        `;
        return;
    }

    const activeId = selectedCareerId();

    state.careerPaths.forEach(career => {
        const isSelected = activeId === career.id;
        const matched = (career.matchedSkills || []).map(skill => skill.toLowerCase());

        const card = document.createElement("article");
        card.className = `career-path-card${isSelected ? " is-selected" : ""}`;

        const skillPillsHTML = career.requiredSkills.map(skill => {
            const hasSkill = matched.includes(skill.toLowerCase());
            return `
                <span class="career-skill-pill${hasSkill ? " matched" : ""}">
                    ${hasSkill ? "✓ " : ""}${escapeHTML(skill)}
                </span>
            `;
        }).join("");

        card.innerHTML = `
            <div>
                <div class="career-path-top">
                    <div>
                        <span class="career-path-category">${escapeHTML(career.category)}</span>
                        <h4>${escapeHTML(career.title)}</h4>
                    </div>
                    <span class="compatibility-badge">
                        ${Number(career.compatibilityPercentage)}% compatible
                    </span>
                </div>

                <div class="compatibility-bar-track" aria-hidden="true">
                    <div class="compatibility-bar-fill" style="width: ${Number(career.compatibilityPercentage)}%;"></div>
                </div>

                <p class="career-path-summary">${escapeHTML(career.summary)}</p>

                <p class="career-path-reason">
                    <strong>Why it fits:</strong> ${escapeHTML(career.reason)}
                </p>

                <div class="career-skills-block">
                    <span class="career-skills-label">
                        Required skills (✓ = detected on your resume):
                    </span>
                    <div class="career-skills-list">${skillPillsHTML}</div>
                </div>
            </div>

            <div class="career-path-actions">
                <button type="button" class="select-career-btn"${isSelected ? ' aria-pressed="true"' : ""}>
                    ${isSelected ? "Selected career ✓" : "Select career"}
                </button>
            </div>
        `;

        card.querySelector(".select-career-btn").addEventListener("click", () => selectCareer(career.id));
        careerGuidanceContainer.appendChild(card);
    });
}


/* =========================
   SKILL IMPROVEMENT ROADMAP
========================= */

function populateRoadmapCareerDropdown() {
    const activeId = selectedCareerId();

    roadmapCareerSelect.replaceChildren(
        ...state.careerPaths.map(career =>
            new Option(
                `${career.title} (${career.compatibilityPercentage}%)`,
                career.id,
                false,
                career.id === activeId
            )
        )
    );
}

roadmapCareerSelect.addEventListener("change", () => selectCareer(roadmapCareerSelect.value));

async function loadSkillImprovement(careerId) {
    if (!state.resume || !careerId) return;

    // If the person switches careers quickly, only the latest response is shown
    const requestId = ++roadmapRequestId;

    try {
        const data = await api("/api/skill-improvement", {
            method: "POST",
            body: { careerId, skills: state.resume.skills || [] }
        });

        if (requestId !== roadmapRequestId) return;

        state.roadmap = data;
        renderSkillRoadmap();
    } catch (err) {
        if (requestId !== roadmapRequestId) return;

        console.error("Skill improvement error:", err);
        skillImprovementContent.innerHTML = `
            <p class="empty-applications">Could not load the skill improvement roadmap.</p>
        `;
    }
}

function renderSkillRoadmap() {
    const roadmap = state.roadmap;
    if (!roadmap || !state.resume) return;

    const careerId = roadmap.career.id;
    const completedMap = state.resume.completedSkillsByCareer || {};
    const completed = (Array.isArray(completedMap[careerId]) ? completedMap[careerId] : [])
        .map(skill => skill.toLowerCase());

    // Skills already found on the resume count as done; the rest are ticked off by hand
    const isDone = item => !item.missing || completed.includes(item.skill.toLowerCase());

    const allItems = LEVELS_ORDER.flatMap(level => roadmap.levels[level] || []);
    const totalCount = allItems.length;
    const doneCount = allItems.filter(isDone).length;
    const progressPercent = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

    const missingHTML = roadmap.missingSkills.length > 0
        ? roadmap.missingSkills
            .map(skill => `<span class="missing-skill-chip">${escapeHTML(skill)}</span>`)
            .join("")
        : `<span class="career-path-summary">You already cover all tracked skills for ${escapeHTML(roadmap.career.title)}.</span>`;

    const levelColumnsHTML = LEVELS_ORDER.map(level => {
        const items = roadmap.levels[level] || [];

        const itemsHTML = items.length > 0
            ? items.map(item => {
                const alreadyHave = !item.missing;
                const checked = isDone(item);
                const checkboxId = `chk-${careerId}-${item.skill}`.replace(/[^a-zA-Z0-9_-]/g, "_");

                return `
                    <div class="roadmap-skill-item">
                        <label class="roadmap-check-label" for="${checkboxId}">
                            <input
                                type="checkbox"
                                id="${checkboxId}"
                                data-skill="${escapeHTML(item.skill)}"
                                ${checked ? "checked" : ""}
                                ${alreadyHave ? "disabled" : ""}
                            >
                            <span class="roadmap-skill-name${checked ? " is-done" : ""}">${escapeHTML(item.skill)}</span>
                            ${alreadyHave
                                ? `<span class="roadmap-missing-tag roadmap-have-tag">On your resume</span>`
                                : `<span class="roadmap-missing-tag">Missing</span>`}
                        </label>
                        <a
                            class="roadmap-resource-link"
                            href="${escapeHTML(item.url)}"
                            target="_blank"
                            rel="noopener noreferrer"
                        >${escapeHTML(item.resourceTitle)} (${escapeHTML(item.platform)}) ↗</a>
                    </div>
                `;
            }).join("")
            : `<p class="career-path-summary">No skills listed for this level.</p>`;

        return `
            <div class="roadmap-level-column">
                <h4 class="roadmap-level-title">${level}</h4>
                ${itemsHTML}
            </div>
        `;
    }).join("");

    skillImprovementContent.innerHTML = `
        <div class="missing-skills-banner">
            <h4>Missing skills for ${escapeHTML(roadmap.career.title)}</h4>
            <div class="missing-skills-pills">${missingHTML}</div>
        </div>

        <div class="roadmap-progress-card">
            <div class="roadmap-progress-top">
                <span>
                    Roadmap progress: <strong>${doneCount} of ${totalCount}</strong> skills covered
                </span>
                <span class="roadmap-progress-pct">${progressPercent}%</span>
            </div>
            <div class="compatibility-bar-track" aria-hidden="true">
                <div class="compatibility-bar-fill" style="width: ${progressPercent}%;"></div>
            </div>
        </div>

        <div class="roadmap-levels-grid">${levelColumnsHTML}</div>
    `;

    skillImprovementContent.querySelectorAll('input[type="checkbox"]:not(:disabled)').forEach(checkbox => {
        checkbox.addEventListener("change", async () => {
            const skillName = checkbox.getAttribute("data-skill");
            const map = { ...(state.resume.completedSkillsByCareer || {}) };
            const list = (Array.isArray(map[careerId]) ? map[careerId] : [])
                .filter(skill => skill.toLowerCase() !== skillName.toLowerCase());

            if (checkbox.checked) list.push(skillName);

            map[careerId] = list;
            state.resume.completedSkillsByCareer = map;
            renderSkillRoadmap();

            await saveState({ completedSkillsByCareer: map });
        });
    });
}


/* =========================
   RESUME ANALYSIS
========================= */

analyseButton.addEventListener("click", async event => {
    event.preventDefault();

    if (!resumeInput.files.length) {
        setStatus("Please select a resume.");
        return;
    }

    const formData = new FormData();
    formData.append("resume", resumeInput.files[0]);

    try {
        analyseButton.disabled = true;
        analyseButton.textContent = "Analysing resume...";
        setStatus("Analysing your resume...");

        const result = await api("/api/upload", { method: "POST", formData });

        if (!result.record) {
            throw new Error("The server did not return the analysis.");
        }

        await hydrate(result.record, Boolean(result.isReturningResume));
        setStatus(result.message || "Resume analysed successfully.");
        resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
        console.error("Analysis error:", error);
        setStatus("Analysis failed: " + error.message);
    } finally {
        analyseButton.disabled = resumeInput.files.length === 0;
        analyseButton.textContent = analyseLabel;
    }
});


/* =========================
   MY APPLICATIONS
========================= */

function displayApplications() {
    applicationsContainer.replaceChildren();

    const applied = appliedJobIds();
    const statuses = (state.resume && state.resume.applicationStatuses) || {};

    const appliedJobs = applied
        .map(jobId => state.allJobs.find(job => String(job.id) === String(jobId)))
        .filter(Boolean);

    if (appliedJobs.length === 0) {
        applicationsContainer.innerHTML = `
            <p class="empty-applications">
                ${state.resume
                    ? "You haven't applied to any jobs yet. Tick “Mark as applied” on a recommended job to track it here."
                    : "Analyse or load a resume, then mark jobs as applied to track them here."}
            </p>
        `;
        return;
    }

    appliedJobs.forEach(job => {
        const card = document.createElement("article");
        card.className = "job-card";

        const selectId = `status-${job.id}`;
        const options = APPLICATION_STATUSES
            .map(status => `<option value="${escapeHTML(status)}">${escapeHTML(status)}</option>`)
            .join("");

        card.innerHTML = `
            <h4>${escapeHTML(job.title)}</h4>
            <p>${escapeHTML(job.company)} · ${escapeHTML(job.location)}</p>

            <div class="application-tracking">
                <label for="${selectId}">Application status:</label>
                <select id="${selectId}" class="status-select">${options}</select>
            </div>
        `;

        const select = card.querySelector("select");
        select.value = statuses[job.id] || "Applied";

        select.addEventListener("change", async () => {
            const updated = { ...(state.resume.applicationStatuses || {}), [job.id]: select.value };
            await saveState({ applicationStatuses: updated });
        });

        applicationsContainer.appendChild(card);
    });
}

async function loadAllJobs() {
    try {
        const data = await api("/api/jobs");
        state.allJobs = Array.isArray(data.jobs) ? data.jobs : [];
        displayApplications();
    } catch (error) {
        console.error("Could not load jobs:", error);
    }
}


/* =========================
   RECOMMENDED JOBS: SEARCH, FILTER & SORT
========================= */

function renderMatchedJobs() {
    const searchTerm = jobSearch.value.toLowerCase().trim();
    const filterValue = jobFilter.value;
    const sortValue = jobSort.value;

    let filteredJobs = [...state.matchedJobs];

    if (searchTerm) {
        filteredJobs = filteredJobs.filter(job =>
            job.title.toLowerCase().includes(searchTerm) ||
            job.company.toLowerCase().includes(searchTerm)
        );
    }

    if (filterValue === "applied") {
        filteredJobs = filteredJobs.filter(job => isApplied(job.id));
    } else if (filterValue === "not-applied") {
        filteredJobs = filteredJobs.filter(job => !isApplied(job.id));
    }

    filteredJobs.sort((a, b) =>
        sortValue === "highest"
            ? b.matchPercentage - a.matchPercentage
            : a.matchPercentage - b.matchPercentage
    );

    jobsContainer.replaceChildren();

    if (filteredJobs.length === 0) {
        jobsContainer.innerHTML = `
            <p class="empty-applications">No jobs found matching your filters.</p>
        `;
        return;
    }

    filteredJobs.forEach(job => {
        const card = document.createElement("article");
        card.className = "job-card";

        const matched = job.matchedSkills.length ? job.matchedSkills.join(", ") : "None";
        const missing = job.missingSkills.length ? job.missingSkills.join(", ") : "None";

        card.innerHTML = `
            <div class="job-card-heading">
                <div>
                    <h4>${escapeHTML(job.title)}</h4>
                    <p>${escapeHTML(job.company)} · ${escapeHTML(job.location)}</p>
                </div>

                <span class="match-percentage">${Number(job.matchPercentage)}% match</span>
            </div>

            <p><strong>Matching skills:</strong> ${escapeHTML(matched)}</p>
            <p><strong>Skills to learn:</strong> ${escapeHTML(missing)}</p>

            <label class="application-checkbox">
                <input type="checkbox" class="apply-checkbox" ${isApplied(job.id) ? "checked" : ""}>
                <span class="checkbox-custom"></span>
                <span class="checkbox-text">Mark as applied</span>
            </label>
        `;

        card.querySelector(".apply-checkbox").addEventListener("change", async function () {
            if (!state.resume) return;

            let applied = appliedJobIds().filter(id => String(id) !== String(job.id));
            const statuses = { ...(state.resume.applicationStatuses || {}) };

            if (this.checked) {
                applied = [...applied, job.id];
            } else {
                delete statuses[job.id];
            }

            // Update the page first, then save in the background
            state.resume.appliedJobs = applied;
            state.resume.applicationStatuses = statuses;
            displayApplications();
            renderMatchedJobs();

            await saveState({ appliedJobs: applied, applicationStatuses: statuses });
        });

        jobsContainer.appendChild(card);
    });
}

jobSearch.addEventListener("input", renderMatchedJobs);
jobFilter.addEventListener("change", renderMatchedJobs);
jobSort.addEventListener("change", renderMatchedJobs);


/* =========================
   START UP
========================= */

async function restoreLastResume() {
    const lastId = safeStorageGet(LAST_RESUME_KEY);
    if (!lastId) return;

    try {
        const data = await api(`/api/resumes/${encodeURIComponent(lastId)}`);
        await hydrate(data.record, true);
    } catch (err) {
        // Forget it only if the server says it is gone; keep it if the server is just offline
        if (err.status === 404) safeStorageRemove(LAST_RESUME_KEY);
    }
}

(async function init() {
    await Promise.all([loadAllJobs(), refreshSavedResumes()]);
    await restoreLastResume();
})();
