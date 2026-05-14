const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ensure temp directory exists
const TEMP_DIR = path.join(__dirname, 'temp');
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR);
}

// Utility imports
const { exec } = require('child_process');
const { downloadVideo } = require('./utils/downloader');
const { splitVideo } = require('./utils/splitter');
const { createZip } = require('./utils/zipper');

// SSE Client Storage
let sseClients = [];

/**
 * Endpoint for SSE progress updates.
 */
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

/**
 * Helper to broadcast status messages to all SSE clients.
 * @param {string} message - The status message to send.
 */
function sendStatus(message) {
  const data = `data: ${JSON.stringify({ message })}\n\n`;
  sseClients.forEach(client => client.write(data));
}

/**
 * Validates if a directory path exists.
 */
app.get('/api/browse', (req, res) => {
  const dirPath = req.query.path;
  if (!dirPath) {
    return res.status(400).json({ error: 'No path provided.' });
  }
  try {
    const exists = fs.existsSync(dirPath) && fs.lstatSync(dirPath).isDirectory();
    res.json({ valid: exists });
  } catch (err) {
    res.json({ valid: false });
  }
});

/**
 * Opens a native macOS directory picker via AppleScript.
 */
app.get('/api/browse-native', (req, res) => {
  const script = `osascript -e 'POSIX path of (choose folder with prompt "Select Output Directory")'`;
  exec(script, (error, stdout, stderr) => {
    if (error) {
      // User likely cancelled
      return res.json({ path: null });
    }
    res.json({ path: stdout.trim() });
  });
});

/**
 * Job orchestrator endpoint.
 */
app.post('/api/start', async (req, res) => {
  const { url, chunkSizeMB, noSplit, outputDir } = req.body;

  // --- Initial Validation ---
  if (!url || !outputDir) {
    return res.status(400).json({ error: 'URL and output directory are required.' });
  }
  if (!noSplit && (!chunkSizeMB || chunkSizeMB <= 0)) {
    return res.status(400).json({ error: 'A valid chunk size is required.' });
  }
  if (!fs.existsSync(outputDir)) {
    return res.status(400).json({ error: 'Output directory does not exist.' });
  }

  res.json({ message: 'Job started.' });

  // --- Run Job ---
  const jobId = Date.now().toString();
  const jobDir = path.join(TEMP_DIR, jobId);
  fs.mkdirSync(jobDir);

  try {
    // Step 1: Download
    sendStatus('Starting download...');
    const videoPath = await downloadVideo(url, jobDir, sendStatus);
    sendStatus(`Download complete: ${path.basename(videoPath)}`);

    let filesToZip = [];

    if (noSplit) {
      // Step 2 (skip split): Use original file
      sendStatus('No split selected. Preparing single file package...');
      filesToZip = [videoPath];
    } else {
      // Step 2: Split video
      sendStatus(`Splitting video into ${chunkSizeMB}MB chunks...`);
      filesToZip = await splitVideo(videoPath, jobDir, chunkSizeMB, sendStatus);
      sendStatus(`Split complete. Created ${filesToZip.length} part(s).`);
    }

    // Step 3: Create ZIP
    sendStatus('Creating ZIP archive...');
    const videoTitle = path.basename(videoPath, path.extname(videoPath));
    const zipPath = await createZip(filesToZip, outputDir, videoTitle);
    sendStatus(`ZIP created successfully at: ${zipPath}`);

    // Step 4: Cleanup
    fs.rmSync(jobDir, { recursive: true, force: true });
    sendStatus('Cleanup complete.');
    sendStatus(`DONE: ${zipPath}`);

  } catch (err) {
    sendStatus(`ERROR: ${err.message}`);
    // Cleanup on failure
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  }
});

app.listen(PORT, () => {
  console.log(`YouTube Splitter running at http://localhost:${PORT}`);
});
