# Developer Implementation Guide
## YouTube to MP4 Downloader & File Splitter

**Version:** 1.0  
**Date:** April 5, 2026  
**Reference PRD:** YouTube_MP4_Splitter_PRD.md  

---

## Prerequisites

Before writing any code, ensure the following are installed on the development machine:

- **Node.js** v18 or higher — https://nodejs.org
- **yt-dlp** — https://github.com/yt-dlp/yt-dlp/releases
- **ffmpeg** — https://ffmpeg.org/download.html

Verify each is accessible from the terminal:

```bash
node --version
yt-dlp --version
ffmpeg -version
```

All three must return version output without errors before proceeding.

---

## Step 1 — Initialize the Project

Create the project folder and initialize a Node.js project.

```bash
mkdir youtube-splitter
cd youtube-splitter
npm init -y
```

Create the full directory structure:

```bash
mkdir public utils temp
touch server.js
touch public/index.html
touch public/style.css
touch public/app.js
touch utils/downloader.js
touch utils/splitter.js
touch utils/zipper.js
```

Your structure should look like this:

```
youtube-splitter/
├── package.json
├── server.js
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── utils/
│   ├── downloader.js
│   ├── splitter.js
│   └── zipper.js
└── temp/              ← auto-created at runtime, do not commit
```

Add `temp/` to a `.gitignore` file:

```bash
echo "temp/" >> .gitignore
echo "node_modules/" >> .gitignore
```

---

## Step 2 — Install npm Dependencies

Install all required backend packages:

```bash
npm install express archiver
```

- **express** — HTTP server and routing
- **archiver** — ZIP file creation

No frontend framework dependencies are required. The UI uses vanilla HTML, CSS, and JavaScript.

Update `package.json` to add a start script:

```json
"scripts": {
  "start": "node server.js"
}
```

---

## Step 3 — Build the Express Server (`server.js`)

This is the application's backbone. Build it in the following order:

### 3.1 — Boilerplate Setup

```javascript
const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
```

### 3.2 — Ensure the Temp Directory Exists

```javascript
const TEMP_DIR = path.join(__dirname, 'temp');
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR);
}
```

### 3.3 — Import Utility Modules

```javascript
const { downloadVideo } = require('./utils/downloader');
const { splitVideo } = require('./utils/splitter');
const { createZip } = require('./utils/zipper');
```

### 3.4 — SSE Status Endpoint (`GET /api/status`)

Server-Sent Events allow the backend to push real-time updates to the browser without polling. Set up a persistent SSE connection:

```javascript
let sseClients = [];

app.get('/api/status', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.push(res);

  req.on('close', () => {
    sseClients = sseClients.filter(client => client !== res);
  });
});

function sendStatus(message) {
  const data = `data: ${JSON.stringify({ message })}\n\n`;
  sseClients.forEach(client => client.write(data));
}
```

### 3.5 — Main Job Endpoint (`POST /api/start`)

This endpoint orchestrates the full workflow:

```javascript
app.post('/api/start', async (req, res) => {
  const { url, chunkSizeMB, noSplit, outputDir } = req.body;

  // --- Input Validation ---
  if (!url || !outputDir) {
    return res.status(400).json({ error: 'URL and output directory are required.' });
  }
  if (!noSplit && (!chunkSizeMB || chunkSizeMB <= 0)) {
    return res.status(400).json({ error: 'A valid chunk size is required when splitting is enabled.' });
  }
  if (!fs.existsSync(outputDir)) {
    return res.status(400).json({ error: 'Output directory does not exist.' });
  }

  res.json({ message: 'Job started.' });

  // --- Create a unique temp working directory for this job ---
  const jobId = Date.now().toString();
  const jobDir = path.join(TEMP_DIR, jobId);
  fs.mkdirSync(jobDir);

  try {
    // Step A: Download
    sendStatus('Starting download...');
    const videoPath = await downloadVideo(url, jobDir, sendStatus);
    sendStatus(`Download complete: ${path.basename(videoPath)}`);

    let filesToZip = [];

    if (noSplit) {
      // Step B (skip split): Use single file
      sendStatus('No split selected. Preparing single file...');
      filesToZip = [videoPath];
    } else {
      // Step B: Split video
      sendStatus(`Splitting video into ${chunkSizeMB}MB chunks...`);
      filesToZip = await splitVideo(videoPath, jobDir, chunkSizeMB, sendStatus);
      sendStatus(`Split complete. ${filesToZip.length} chunk(s) created.`);
    }

    // Step C: Create ZIP
    sendStatus('Creating ZIP archive...');
    const zipPath = await createZip(filesToZip, outputDir, path.basename(videoPath, '.mp4'));
    sendStatus(`ZIP created: ${zipPath}`);

    // Step D: Cleanup temp directory
    fs.rmSync(jobDir, { recursive: true, force: true });
    sendStatus('Temporary files cleaned up.');
    sendStatus(`DONE: ${zipPath}`);

  } catch (err) {
    sendStatus(`ERROR: ${err.message}`);
    // Cleanup on failure
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  }
});
```

### 3.6 — Directory Browse Endpoint (`GET /api/browse`)

This endpoint returns a simple helper. Full native directory picking requires Electron. For a standard Node/browser app, the frontend will use a text input for the path. This endpoint can be used to validate that a typed path exists:

```javascript
app.get('/api/browse', (req, res) => {
  const dirPath = req.query.path;
  if (!dirPath) {
    return res.status(400).json({ error: 'No path provided.' });
  }
  const exists = fs.existsSync(dirPath) && fs.lstatSync(dirPath).isDirectory();
  res.json({ valid: exists });
});
```

> **Note for Antigravity:** If Google Antigravity supports Electron-style native dialogs or a file system access API, replace this endpoint with a native `showDirectoryPicker()` call in the frontend `app.js`.

### 3.7 — Start the Server

```javascript
app.listen(PORT, () => {
  console.log(`YouTube Splitter running at http://localhost:${PORT}`);
});
```

---

## Step 4 — Build the Downloader Utility (`utils/downloader.js`)

This module wraps the `yt-dlp` binary as a Node.js child process.

```javascript
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function downloadVideo(url, jobDir, onStatus) {
  return new Promise((resolve, reject) => {
    const outputTemplate = path.join(jobDir, '%(title)s.%(ext)s');

    const args = [
      '-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      '--merge-output-format', 'mp4',
      '-o', outputTemplate,
      '--no-playlist',
      url
    ];

    const proc = spawn('yt-dlp', args);

    proc.stdout.on('data', (data) => {
      const line = data.toString().trim();
      if (line) onStatus(line);
    });

    proc.stderr.on('data', (data) => {
      const line = data.toString().trim();
      if (line) onStatus(`[yt-dlp] ${line}`);
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`yt-dlp exited with code ${code}. Is yt-dlp installed and in your PATH?`));
      }

      // Find the downloaded MP4 file in the job directory
      const files = fs.readdirSync(jobDir).filter(f => f.endsWith('.mp4'));
      if (files.length === 0) {
        return reject(new Error('Download completed but no MP4 file was found in temp directory.'));
      }

      resolve(path.join(jobDir, files[0]));
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to start yt-dlp: ${err.message}. Is yt-dlp installed?`));
    });
  });
}

module.exports = { downloadVideo };
```

---

## Step 5 — Build the Splitter Utility (`utils/splitter.js`)

This module wraps `ffmpeg` to split the MP4 into byte-sized segments using stream copy (no re-encoding).

```javascript
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function splitVideo(inputPath, jobDir, chunkSizeMB, onStatus) {
  return new Promise((resolve, reject) => {
    const chunkSizeBytes = chunkSizeMB * 1024 * 1024;
    const baseName = path.basename(inputPath, '.mp4');
    const outputPattern = path.join(jobDir, `${baseName}_part%03d.mp4`);

    const args = [
      '-i', inputPath,
      '-c', 'copy',
      '-f', 'segment',
      '-segment_size', String(chunkSizeBytes),
      '-reset_timestamps', '1',
      '-avoid_negative_ts', 'make_zero',
      outputPattern
    ];

    const proc = spawn('ffmpeg', args);

    proc.stderr.on('data', (data) => {
      const line = data.toString().trim();
      if (line) onStatus(`[ffmpeg] ${line}`);
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`ffmpeg exited with code ${code}. Is ffmpeg installed and in your PATH?`));
      }

      // Collect all chunk files, sorted
      const chunks = fs.readdirSync(jobDir)
        .filter(f => f.startsWith(`${baseName}_part`) && f.endsWith('.mp4'))
        .sort()
        .map(f => path.join(jobDir, f));

      if (chunks.length === 0) {
        return reject(new Error('Splitting completed but no chunk files were found.'));
      }

      resolve(chunks);
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to start ffmpeg: ${err.message}. Is ffmpeg installed?`));
    });
  });
}

module.exports = { splitVideo };
```

> **Important:** `ffmpeg`'s `-segment_size` splits at keyframe boundaries. Chunk file sizes will be close to but not exactly the specified MB value. This is expected and acceptable per the PRD.

---

## Step 6 — Build the Zipper Utility (`utils/zipper.js`)

This module uses the `archiver` package to create a ZIP of all output files.

```javascript
const archiver = require('archiver');
const fs = require('fs');
const path = require('path');

function sanitizeFilename(name) {
  return name.replace(/[^a-zA-Z0-9_\-\.]/g, '_').substring(0, 100);
}

function createZip(filePaths, outputDir, baseName) {
  return new Promise((resolve, reject) => {
    const safeName = sanitizeFilename(baseName);
    const zipPath = path.join(outputDir, `${safeName}.zip`);
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 0 } }); // level 0 = no compression (video files don't compress)

    output.on('close', () => resolve(zipPath));
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    filePaths.forEach(filePath => {
      archive.file(filePath, { name: path.basename(filePath) });
    });

    archive.finalize();
  });
}

module.exports = { createZip };
```

> **Note:** Compression level is set to `0` intentionally. MP4 files are already compressed and re-compressing them wastes CPU time with no meaningful size reduction.

---

## Step 7 — Build the Frontend HTML (`public/index.html`)

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>YouTube MP4 Splitter</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <div class="container">
    <h1>YouTube MP4 Downloader & Splitter</h1>
    <p class="subtitle">Download a YouTube video and split it into upload-friendly chunks.</p>

    <div class="form-group">
      <label for="url">YouTube URL</label>
      <input type="text" id="url" placeholder="https://www.youtube.com/watch?v=..." />
    </div>

    <div class="form-row">
      <div class="form-group flex-1">
        <label for="chunkSize">Chunk Size (MB)</label>
        <input type="number" id="chunkSize" value="200" min="1" />
      </div>
      <div class="form-group checkbox-group">
        <label>
          <input type="checkbox" id="noSplit" />
          No Split (single file)
        </label>
      </div>
    </div>

    <div class="form-group">
      <label for="outputDir">Output Directory</label>
      <div class="dir-row">
        <input type="text" id="outputDir" placeholder="/Users/you/Downloads or C:\Users\you\Downloads" />
        <button id="validateBtn" class="btn-secondary">Validate Path</button>
      </div>
    </div>

    <button id="startBtn" class="btn-primary">Start</button>

    <div class="status-box">
      <div class="status-header">Status</div>
      <div id="statusLog" class="status-log"></div>
    </div>
  </div>

  <script src="app.js"></script>
</body>
</html>
```

---

## Step 8 — Build the Frontend Styles (`public/style.css`)

```css
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  background: #f4f6f9;
  color: #1a1a2e;
  padding: 40px 20px;
}

.container {
  max-width: 680px;
  margin: 0 auto;
  background: #fff;
  border-radius: 12px;
  padding: 36px;
  box-shadow: 0 4px 24px rgba(0,0,0,0.08);
}

h1 { font-size: 1.6rem; margin-bottom: 6px; }
.subtitle { color: #666; font-size: 0.95rem; margin-bottom: 28px; }

.form-group { margin-bottom: 20px; }
.form-group label { display: block; font-weight: 600; margin-bottom: 6px; font-size: 0.9rem; }
.form-group input[type="text"],
.form-group input[type="number"] {
  width: 100%;
  padding: 10px 14px;
  border: 1px solid #d0d7de;
  border-radius: 8px;
  font-size: 0.95rem;
  transition: border-color 0.2s;
}
.form-group input:focus { outline: none; border-color: #4361ee; }
.form-group input:disabled { background: #f0f0f0; color: #aaa; cursor: not-allowed; }

.form-row { display: flex; gap: 20px; align-items: flex-end; }
.flex-1 { flex: 1; }

.checkbox-group { display: flex; align-items: center; padding-bottom: 4px; }
.checkbox-group label { display: flex; align-items: center; gap: 8px; font-weight: 500; cursor: pointer; }
.checkbox-group input[type="checkbox"] { width: 18px; height: 18px; cursor: pointer; }

.dir-row { display: flex; gap: 10px; }
.dir-row input { flex: 1; }

.btn-primary {
  width: 100%;
  padding: 12px;
  background: #4361ee;
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: 1rem;
  font-weight: 600;
  cursor: pointer;
  margin-top: 8px;
  transition: background 0.2s;
}
.btn-primary:hover { background: #3251d4; }
.btn-primary:disabled { background: #a0aec0; cursor: not-allowed; }

.btn-secondary {
  padding: 10px 16px;
  background: #eef0f4;
  border: 1px solid #d0d7de;
  border-radius: 8px;
  font-size: 0.9rem;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.2s;
}
.btn-secondary:hover { background: #e0e4eb; }

.status-box {
  margin-top: 28px;
  border: 1px solid #d0d7de;
  border-radius: 8px;
  overflow: hidden;
}
.status-header {
  background: #f4f6f9;
  padding: 8px 14px;
  font-size: 0.8rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #555;
  border-bottom: 1px solid #d0d7de;
}
.status-log {
  min-height: 160px;
  max-height: 300px;
  overflow-y: auto;
  padding: 12px 14px;
  font-family: 'Courier New', monospace;
  font-size: 0.82rem;
  line-height: 1.7;
  background: #1a1a2e;
  color: #a9ffc8;
}
.status-log .error { color: #ff6b6b; }
.status-log .done  { color: #ffd166; font-weight: bold; }
```

---

## Step 9 — Build the Frontend Logic (`public/app.js`)

```javascript
const urlInput       = document.getElementById('url');
const chunkSizeInput = document.getElementById('chunkSize');
const noSplitCheck   = document.getElementById('noSplit');
const outputDirInput = document.getElementById('outputDir');
const validateBtn    = document.getElementById('validateBtn');
const startBtn       = document.getElementById('startBtn');
const statusLog      = document.getElementById('statusLog');

// --- Toggle chunk size field based on No Split checkbox ---
noSplitCheck.addEventListener('change', () => {
  chunkSizeInput.disabled = noSplitCheck.checked;
});

// --- Validate directory path via backend ---
validateBtn.addEventListener('click', async () => {
  const dirPath = outputDirInput.value.trim();
  if (!dirPath) { return appendStatus('Please enter a directory path first.', 'error'); }

  try {
    const res = await fetch(`/api/browse?path=${encodeURIComponent(dirPath)}`);
    const data = await res.json();
    if (data.valid) {
      appendStatus(`Path is valid: ${dirPath}`);
    } else {
      appendStatus(`Path not found or is not a directory: ${dirPath}`, 'error');
    }
  } catch (e) {
    appendStatus('Could not validate path.', 'error');
  }
});

// --- Start button click handler ---
startBtn.addEventListener('click', async () => {
  const url       = urlInput.value.trim();
  const chunkSize = parseInt(chunkSizeInput.value, 10);
  const noSplit   = noSplitCheck.checked;
  const outputDir = outputDirInput.value.trim();

  // Frontend validation
  if (!url || !isValidYouTubeUrl(url)) {
    return appendStatus('Please enter a valid YouTube URL.', 'error');
  }
  if (!outputDir) {
    return appendStatus('Please enter an output directory.', 'error');
  }
  if (!noSplit && (!chunkSize || chunkSize <= 0)) {
    return appendStatus('Please enter a valid chunk size in MB.', 'error');
  }

  // Lock UI during processing
  startBtn.disabled = true;
  startBtn.textContent = 'Processing…';
  statusLog.innerHTML = '';

  // Open SSE connection before posting to avoid missing early messages
  const evtSource = new EventSource('/api/status');
  evtSource.onmessage = (event) => {
    const { message } = JSON.parse(event.data);
    const cssClass = message.startsWith('ERROR') ? 'error' : message.startsWith('DONE') ? 'done' : '';
    appendStatus(message, cssClass);

    if (message.startsWith('DONE') || message.startsWith('ERROR')) {
      evtSource.close();
      startBtn.disabled = false;
      startBtn.textContent = 'Start';
    }
  };
  evtSource.onerror = () => {
    appendStatus('Lost connection to server.', 'error');
    evtSource.close();
    startBtn.disabled = false;
    startBtn.textContent = 'Start';
  };

  // Submit the job
  try {
    const res = await fetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, chunkSizeMB: chunkSize, noSplit, outputDir })
    });
    const data = await res.json();
    if (data.error) {
      appendStatus(data.error, 'error');
      evtSource.close();
      startBtn.disabled = false;
      startBtn.textContent = 'Start';
    }
  } catch (e) {
    appendStatus('Failed to contact the server.', 'error');
    evtSource.close();
    startBtn.disabled = false;
    startBtn.textContent = 'Start';
  }
});

// --- Helpers ---
function appendStatus(message, cssClass = '') {
  const line = document.createElement('div');
  if (cssClass) line.classList.add(cssClass);
  line.textContent = message;
  statusLog.appendChild(line);
  statusLog.scrollTop = statusLog.scrollHeight;
}

function isValidYouTubeUrl(url) {
  return /^https?:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/)[\w\-]{11}/.test(url);
}
```

---

## Step 10 — Test the Application

### 10.1 — Start the Server

```bash
npm start
```

You should see:

```
YouTube Splitter running at http://localhost:3000
```

Open a browser and navigate to `http://localhost:3000`.

### 10.2 — Manual Test Cases

Run through each of the following manually:

| Test | Steps | Expected Result |
|------|-------|----------------|
| Valid URL + Split | Enter valid URL, set chunk size to 50MB, enter valid output dir, click Start | ZIP created in output dir containing multiple chunk files |
| Valid URL + No Split | Check "No Split", enter valid URL and output dir, click Start | ZIP created containing one MP4 file |
| Invalid URL | Enter a non-YouTube URL, click Start | Error message shown in status log |
| Missing output dir | Leave output dir blank, click Start | Error message shown before job starts |
| Invalid path | Enter a directory path that doesn't exist, click Validate | Error message shown |
| Valid path | Enter a real directory, click Validate | Success message shown |
| Chunk size disabled | Check "No Split" | Chunk size input becomes grayed out and uneditable |
| Chunk size re-enabled | Uncheck "No Split" | Chunk size input becomes editable again |

### 10.3 — Check Output

After a successful run, confirm:

- A `.zip` file exists in the specified output directory.
- The ZIP contains the expected number of MP4 parts (or one file if No Split was selected).
- The `temp/` directory is empty after the job completes.

---

## Step 11 — Error Scenario Handling Checklist

Before shipping, verify these error paths are handled gracefully:

- [ ] `yt-dlp` not installed → status log shows: *"Failed to start yt-dlp: ... Is yt-dlp installed?"*
- [ ] `ffmpeg` not installed → status log shows: *"Failed to start ffmpeg: ... Is ffmpeg installed?"*
- [ ] Invalid YouTube URL → caught by frontend regex before job starts
- [ ] Non-existent output directory → caught by backend before job starts
- [ ] Download fails mid-way → error reported, temp directory cleaned up
- [ ] ZIP creation fails → error reported, temp directory cleaned up

---

## Step 12 — Running the App (End-User Instructions)

Include these instructions in a `README.md` for the end user:

```markdown
## Setup

1. Install Node.js from https://nodejs.org
2. Install yt-dlp from https://github.com/yt-dlp/yt-dlp/releases
3. Install ffmpeg from https://ffmpeg.org/download.html
4. Ensure all three are in your system PATH
5. Open a terminal in this folder and run:

   npm install
   npm start

6. Open your browser to http://localhost:3000
```

---

## Appendix: File Summary

| File | Purpose |
|------|---------|
| `server.js` | Express server, API endpoints, SSE status broadcast |
| `utils/downloader.js` | Wraps `yt-dlp` as a child process |
| `utils/splitter.js` | Wraps `ffmpeg` for segment splitting |
| `utils/zipper.js` | Creates ZIP archive using `archiver` |
| `public/index.html` | UI markup |
| `public/style.css` | UI styles |
| `public/app.js` | Frontend logic, SSE listener, form handling |

---

*End of Developer Implementation Guide*
