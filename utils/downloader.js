const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

/**
 * Downloads a YouTube video using yt-dlp.
 * @param {string} url - The YouTube URL.
 * @param {string} jobDir - The temporary directory for this job.
 * @param {function} onStatus - Callback function for status updates.
 * @returns {Promise<string>} - The path to the downloaded MP4 file.
 */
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
      if (line) {
        // Special case: yt-dlp progress lines
        if (line.includes('[download]') && line.includes('%')) {
          // Format: [download]  45.2% of 200MB at 12MiB/s
          const match = line.match(/(\d+\.\d+)% of ([\w\.\s]+) at ([\w\.\/]+)/);
          if (match) {
            onStatus(`Download: ${match[1]}% | Size: ${match[2]} | Speed: ${match[3]}`);
          } else {
            // Fallback for simple progress
            onStatus(line);
          }
        } else {
          onStatus(line);
        }
      }
    });

    proc.stderr.on('data', (data) => {
      const line = data.toString().trim();
      if (line) onStatus(`[yt-dlp] ${line}`);
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`yt-dlp exited with code ${code}. Is yt-dlp installed and in your PATH?`));
      }

      // 5. Post-Download Synchronization
      // Ensure the file exists and is stable before finalizing
      setTimeout(() => {
        const files = fs.readdirSync(jobDir).filter(f => f.endsWith('.mp4'));
        if (files.length === 0) {
          return reject(new Error('Download completed but no MP4 file was found in temp directory.'));
        }
        
        const videoPath = path.join(jobDir, files[0]);
        const stats = fs.statSync(videoPath);
        if (stats.size === 0) {
          return reject(new Error('Downloaded video file is empty.'));
        }
        
        resolve(videoPath);
      }, 1000); // 1 second buffer for file system flush
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to start yt-dlp: ${err.message}. Is yt-dlp installed?`));
    });
  });
}

module.exports = { downloadVideo };
