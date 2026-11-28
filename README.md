# CareerMatch AI

Upload your resume and get a clear picture of where your skills can take you. CareerMatch AI reads a PDF or DOCX resume, detects the skills in it, and suggests matching career paths, a learning roadmap and jobs that fit.

## Features

- **Resume analysis**: upload a PDF or DOCX (up to 5 MB) and see the skills found in it.
- **Career guidance**: career paths ranked by how well they match your skills.
- **Skill improvement roadmap**: missing skills, leveled learning steps and a completion checklist for a career you choose.
- **Job matching**: jobs ranked by how closely they fit your skills, with search, filter and sort.
- **Application tracker**: mark jobs as applied and keep track of them in one place.
- **Saved resumes**: reopen a previous analysis without uploading the file again.

## Tech stack

- **Frontend:** HTML, CSS, vanilla JavaScript
- **Backend:** Node.js, Express
- **File handling:** Multer
- **Resume parsing:** pdfjs-dist (PDF), Mammoth (DOCX)

## Project structure

```
careermatch-ai/
├── public/
│   ├── images/
│   ├── index.html
│   ├── script.js
│   └── style.css
├── server.js        # Express server and API
├── skills.js        # Skill detection logic
├── package.json
└── README.md
```

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) (v18 or newer recommended)
- npm (comes with Node.js)

### Installation

```bash
git clone https://github.com/YOUR-USERNAME/careermatch-ai.git
cd careermatch-ai
npm install
```

### Run the app

```bash
npm start
```

Then open [http://localhost:5000](http://localhost:5000) in your browser.

To use a different port, set the `PORT` environment variable before starting the server.

## How it works

1. You upload a resume. The server extracts its text and matches it against a database of skills (including common aliases such as "NodeJS" or "ReactJS").
2. The detected skills are scored against career paths and job listings.
3. The result is saved so you can reopen it later from the **Your saved resumes** dropdown.

Each browser gets a random token, so you only see the resumes you uploaded yourself.

## API overview

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| `GET` | `/api/health` | Server status check |
| `POST` | `/api/upload` | Upload and analyse a resume |
| `GET` | `/api/resumes` | List your saved resumes |
| `GET` | `/api/resumes/:resumeId` | Load one saved resume |
| `PATCH` | `/api/resumes/:resumeId/state` | Update saved progress and applications |
| `POST` | `/api/career-guidance` | Career paths for a list of skills |
| `POST` | `/api/skill-improvement` | Learning roadmap for a target career |
| `POST` | `/api/match` | Job matches for a list of skills |
| `GET` | `/api/jobs` | All available jobs |

## Privacy

- Uploaded resume files are only kept while they are being analysed.
- Analysis results are stored in `resume-history.json` on the server. This file is excluded from Git, so personal data is never committed.

## Deployment

GitHub Pages cannot run this project because it needs the Node.js server. Deploy it to a Node host such as [Render](https://render.com) or [Railway](https://railway.app):

- **Build command:** `npm install`
- **Start command:** `npm start`

Note: on free hosting tiers the disk is temporary, so saved resumes may be cleared when the service restarts.

## Roadmap

- Delete button for saved resumes
- Persistent database for saved data
- More skills and career paths

## License

This project is licensed under the MIT License.
