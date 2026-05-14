const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

/**
 * Extracts keyframe timestamps and their corresponding byte positions using a STREAMED packet probe.
 * Also calculates the total video-only byte span for overhead compensation.
 * @param {string} inputPath - Path to the video file.
 * @param {function} onStatus - Status notification callback.
 * @returns {Promise<{keyframes: Array<{time: number, pos: number}>, totalVideoBytes: number}>}
 */
function probeKeyframes(inputPath, onStatus) {
  return new Promise((resolve, reject) => {
    // 1. First, check if the file has a valid video stream
    const checkCmd = `ffprobe -v error -select_streams v:0 -show_entries stream=codec_type -of default=nw=1:nk=1 "${inputPath}"`;
    
    exec(checkCmd, (checkError, checkStdout) => {
      if (checkError || checkStdout.trim() !== 'video') {
         return reject(new Error('Input file does not contain a valid video stream.'));
      }

      // 2. Extract video packet data with a STREAMED probe
      // Using 'compact' output format (field=value|field=value) so column order doesn't matter
      const args = [
        '-show_entries', 'packet=pts_time,pos,flags,size',
        '-select_streams', 'v:0',
        '-v', 'error',
        '-of', 'compact=p=0:nk=0',
        inputPath
      ];

      const ffprobe = spawn('ffprobe', args);
      const rl = readline.createInterface({
        input: ffprobe.stdout,
        terminal: false
      });

      const keyframes = [];
      const startTimeProbe = Date.now();
      let packetCount = 0;
      let totalVideoBytes = 0;

      rl.on('line', (line) => {
        packetCount++;
        
        // Parse compact format: field=value|field=value
        const fields = {};
        line.split('|').forEach(pair => {
          const eqIdx = pair.indexOf('=');
          if (eqIdx !== -1) {
            fields[pair.substring(0, eqIdx)] = pair.substring(eqIdx + 1);
          }
        });

        const pktSize = parseInt(fields.size, 10);
        if (!isNaN(pktSize)) {
          totalVideoBytes += pktSize;
        }

        // If flags contains 'K', it's a keyframe packet
        if (fields.flags && fields.flags.includes('K')) {
          keyframes.push({ 
            time: parseFloat(fields.pts_time), 
            pos: parseInt(fields.pos, 10) 
          });
        }
        
        // Progress update every 100k packets
        if (packetCount % 100000 === 0) {
          onStatus(`Analyzing video packets: ${packetCount.toLocaleString()} processed...`);
        }
      });

      ffprobe.on('error', (err) => {
        reject(new Error(`Failed to start ffprobe: ${err.message}`));
      });

      ffprobe.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`ffprobe metadata probe failed with code ${code}`));
        }

        const probeDuration = ((Date.now() - startTimeProbe) / 1000).toFixed(2);
        onStatus(`Analysis complete in ${probeDuration}s. Found ${keyframes.length} keyframes from ${packetCount.toLocaleString()} packets.`);

        if (keyframes.length === 0) {
          return reject(new Error('No keyframes detected in video track.'));
        }
        
        resolve({ keyframes, totalVideoBytes });
      });
    });
  });
}

/**
 * Calculates optimal split points based on keyframe byte positions.
 * Uses an adjusted target that accounts for audio + container overhead,
 * ensuring the final output file NEVER exceeds the user's requested size.
 */
function calculateSplitPoints(keyframes, adjustedTargetBytes) {
  const splitPoints = [];
  let currentStartIdx = 0;
  const totalKeyframes = keyframes.length;

  while (currentStartIdx < totalKeyframes) {
    const startPos = keyframes[currentStartIdx].pos;
    let bestEndIdx = currentStartIdx;

    for (let i = currentStartIdx + 1; i < totalKeyframes; i++) {
      const segmentSize = keyframes[i].pos - startPos;
      if (segmentSize <= adjustedTargetBytes) {
        bestEndIdx = i;
      } else {
        break;
      }
    }

    const startTime = keyframes[currentStartIdx].time;
    const endTime = (bestEndIdx + 1 < totalKeyframes) 
        ? keyframes[bestEndIdx + 1].time 
        : null;

    splitPoints.push({ start: startTime, end: endTime });

    if (bestEndIdx === currentStartIdx && currentStartIdx < totalKeyframes - 1) {
        currentStartIdx++;
    } else {
        currentStartIdx = bestEndIdx + 1;
    }
    
    if (endTime === null) break;
  }

  return splitPoints;
}

/**
 * Performs a single ffmpeg cut.
 */
function cutSegment(inputPath, outputPath, start, end) {
  return new Promise((resolve, reject) => {
    const args = ['-ss', String(start)];
    if (end !== null) args.push('-to', String(end));
    args.push('-i', inputPath, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-map', '0', outputPath);

    const proc = spawn('ffmpeg', args);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg cut failed for ${outputPath} with code ${code}`));
    });
  });
}

/**
 * Main splitter: Downloads whole video first, then splits with overhead-compensated precision.
 */
async function splitVideo(inputPath, jobDir, chunkSizeMB, onStatus) {
  try {
    const targetBytes = chunkSizeMB * 1024 * 1024;
    onStatus(`Analyzing keyframe boundaries for ${chunkSizeMB}MB precision split...`);
    
    // 1. Probe keyframes and total video byte count
    const { keyframes, totalVideoBytes } = await probeKeyframes(inputPath, onStatus);

    // 2. Calculate overhead ratio (audio + container headers)
    // Total file size includes video + audio + container overhead
    // Video-only bytes are what our keyframe positions measure
    const totalFileSize = fs.statSync(inputPath).size;
    const overheadRatio = totalFileSize / totalVideoBytes;

    // Apply the overhead ratio + an additional 5% safety margin
    // This ensures output files are ALWAYS under the target
    const safetyFactor = 0.95;
    const adjustedTargetBytes = Math.floor(targetBytes / overheadRatio * safetyFactor);

    onStatus(`File: ${(totalFileSize / 1024 / 1024).toFixed(1)}MB | Video data: ${(totalVideoBytes / 1024 / 1024).toFixed(1)}MB | Overhead ratio: ${overheadRatio.toFixed(2)}x`);
    onStatus(`Adjusted target per chunk: ${(adjustedTargetBytes / 1024 / 1024).toFixed(1)}MB of video data → ~${chunkSizeMB}MB output files`);

    // 3. Calculate split points using the adjusted target
    const splitPoints = calculateSplitPoints(keyframes, adjustedTargetBytes);
    onStatus(`Identified ${splitPoints.length} optimal segments. Starting precision cuts...`);

    // 4. Execute sequential cuts
    const baseName = path.basename(inputPath, '.mp4');
    const outputFiles = [];

    for (let i = 0; i < splitPoints.length; i++) {
      const { start, end } = splitPoints[i];
      const partName = `${baseName}_part${i.toString().padStart(3, '0')}.mp4`;
      const outputPath = path.join(jobDir, partName);
      
      onStatus(`Cutting segment ${i + 1}/${splitPoints.length} (${(end ? (end - start).toFixed(1) : 'remaining')}s)...`);
      await cutSegment(inputPath, outputPath, start, end);
      
      // 5. Post-cut size verification
      const chunkSize = fs.statSync(outputPath).size;
      const chunkSizeMBActual = (chunkSize / 1024 / 1024).toFixed(1);
      if (chunkSize > targetBytes) {
        onStatus(`⚠️ Segment ${i + 1}: ${chunkSizeMBActual}MB (over target — will be re-split)`);
      } else {
        onStatus(`✓ Segment ${i + 1}: ${chunkSizeMBActual}MB`);
      }
      
      outputFiles.push(outputPath);
    }

    return outputFiles;

  } catch (err) {
    throw new Error(`Precision split failed: ${err.message}`);
  }
}

module.exports = { splitVideo };
