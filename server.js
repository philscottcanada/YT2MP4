const express = require('express');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');

// Dependency binaries
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;
const ytDlp = require('yt-dlp-exec');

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
 */
function sendStatus(message) {
  const data = `data: ${JSON.stringify({ message })}\n\n`;
  sseClients.forEach(client => client.write(data));
}

/**
 * Checks if required binaries are available.
 */
app.get('/api/check-dependencies', async (req, res) => {
  const results = {
    ffmpeg: !!ffmpegPath,
    ffprobe: !!ffprobePath,
    ytDlp: true // yt-dlp-exec handles its own binary
  };
  
  const allOk = Object.values(results).every(v => v);
  res.json({ ok: allOk, details: results });
});

/**
 * Opens a native directory picker based on the OS.
 * Windows: uses PowerShell -EncodedCommand (base64 UTF-16LE) to avoid
 *   shell escaping issues with $ variables.
 * macOS: uses osascript AppleScript.
 */
app.get('/api/browse-native', (req, res) => {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  if (isWin) {
    // Build the PowerShell script and base64-encode it as UTF-16LE.
    // This avoids ALL quoting/escaping issues with $ variables.
    const psLines = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$f.Description = "Select Output Directory"',
      '$f.ShowNewFolderButton = $true',
      'if ($f.ShowDialog() -eq "OK") { Write-Output $f.SelectedPath }'
    ];
    const encoded = Buffer.from(psLines.join('\n'), 'utf16le').toString('base64');

    exec(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, (error, stdout, stderr) => {
      if (error) return res.json({ path: null });
      // stdout may contain CLIXML progress noise on stderr; filter to the real path line
      const lines = stdout.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#<') && !l.startsWith('<'));
      const selectedPath = lines[0] || null;
      res.json({ path: selectedPath });
    });
  } else if (isMac) {
    // macOS: AppleScript Folder Browser
    const script = `osascript -e 'POSIX path of (choose folder with prompt "Select Output Directory")'`;
    exec(script, (error, stdout) => {
      if (error || !stdout.trim()) return res.json({ path: null });
      res.json({ path: stdout.trim() });
    });
  } else {
    res.status(501).json({ error: 'Native picker not supported on this OS.' });
  }
});

/**
 * Job orchestrator endpoint.
 */
app.post('/api/start', async (req, res) => {
  const { url, chunkSizeMB, noSplit, outputDir } = req.body;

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

  const jobId = Date.now().toString();
  const jobDir = path.join(TEMP_DIR, jobId);
  fs.mkdirSync(jobDir);

  try {
    sendStatus('Starting download...');
    const videoPath = await downloadVideo(url, jobDir, sendStatus);
    sendStatus(`Download complete: ${path.basename(videoPath)}`);

    let filesToZip = [];
    if (noSplit) {
      filesToZip = [videoPath];
    } else {
      sendStatus(`Splitting video into ${chunkSizeMB}MB chunks...`);
      filesToZip = await splitVideo(videoPath, jobDir, chunkSizeMB, sendStatus);
      sendStatus(`Split complete. Created ${filesToZip.length} part(s).`);
    }

    sendStatus('Creating ZIP archive...');
    const videoTitle = path.basename(videoPath, path.extname(videoPath));
    const zipPath = await createZip(filesToZip, outputDir, videoTitle);
    sendStatus(`ZIP created successfully at: ${zipPath}`);

    fs.rmSync(jobDir, { recursive: true, force: true });
    sendStatus('Cleanup complete.');
    sendStatus(`DONE: ${zipPath}`);

  } catch (err) {
    sendStatus(`ERROR: ${err.message}`);
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  }
});

app.listen(PORT, () => {
  console.log(`YouTube Splitter running at http://localhost:${PORT}`);
});
