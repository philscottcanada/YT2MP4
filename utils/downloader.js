const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Resolve the bundled yt-dlp binary path from yt-dlp-exec
const ytDlpDir = path.dirname(require.resolve('yt-dlp-exec/package.json'));
const ytDlpBin = path.join(ytDlpDir, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

// Resolve the bundled ffmpeg binary path (needed by yt-dlp for merging audio+video)
const ffmpegBin = require('ffmpeg-static');

/**
 * Downloads a YouTube video using the bundled yt-dlp binary.
 * Passes the bundled ffmpeg path so yt-dlp can merge best video + best audio into one MP4.
 * @param {string} url - The YouTube URL.
 * @param {string} jobDir - The temporary directory for this job.
 * @param {function} onStatus - Callback function for status updates.
 * @returns {Promise<string>} - The path to the downloaded MP4 file.
 */
function downloadVideo(url, jobDir, onStatus) {
  return new Promise((resolve, reject) => {
    const outputTemplate = path.join(jobDir, '%(title)s.%(ext)s');

    const args = [
      // Tell yt-dlp where to find the bundled ffmpeg for merging
      '--ffmpeg-location', ffmpegBin,
      '-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      '--merge-output-format', 'mp4',
      '-o', outputTemplate,
      '--no-playlist',
      url
    ];

    onStatus(`Using yt-dlp: ${path.basename(ytDlpBin)}`);
    const proc = spawn(ytDlpBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    proc.stdout.on('data', (data) => {
      const lines = data.toString().split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.includes('[download]') && trimmed.includes('%')) {
          const match = trimmed.match(/(\d+\.?\d*)%\s+of\s+([\S]+)\s+at\s+([\S]+)/);
          if (match) {
            onStatus(`Download: ${match[1]}% | Size: ${match[2]} | Speed: ${match[3]}`);
          } else {
            onStatus(trimmed);
          }
        } else {
          onStatus(trimmed);
        }
      }
    });

    proc.stderr.on('data', (data) => {
      const lines = data.toString().split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) onStatus(`[yt-dlp] ${trimmed}`);
      }
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`yt-dlp exited with code ${code}.`));
      }

      // Give the filesystem a moment to flush, then find the output MP4
      setTimeout(() => {
        const files = fs.readdirSync(jobDir).filter(f => f.endsWith('.mp4'));
        if (files.length === 0) {
          return reject(new Error('Download completed but no MP4 file was found.'));
        }
        const videoPath = path.join(jobDir, files[0]);
        const stats = fs.statSync(videoPath);
        if (stats.size === 0) {
          return reject(new Error('Downloaded video file is empty.'));
        }
        resolve(videoPath);
      }, 1000);
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to start yt-dlp: ${err.message}`));
    });
  });
}

module.exports = { downloadVideo };
