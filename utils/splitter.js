const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

// Dependency binaries
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

/**
 * Extracts keyframe timestamps and their corresponding byte positions using a STREAMED packet probe.
 */
function probeKeyframes(inputPath, onStatus) {
  return new Promise((resolve, reject) => {
    // 1. First, check if the file has a valid video stream
    const checkCmd = `"${ffprobePath}" -v error -select_streams v:0 -show_entries stream=codec_type -of default=nw=1:nk=1 "${inputPath}"`;
    
    exec(checkCmd, (checkError, checkStdout) => {
      if (checkError || checkStdout.trim() !== 'video') {
         return reject(new Error('Input file does not contain a valid video stream.'));
      }

      const args = [
        '-show_entries', 'packet=pts_time,pos,flags,size',
        '-select_streams', 'v:0',
        '-v', 'error',
        '-of', 'compact=p=0:nk=0',
        inputPath
      ];

      const ffprobe = spawn(ffprobePath, args);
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

        if (fields.flags && fields.flags.includes('K')) {
          keyframes.push({ 
            time: parseFloat(fields.pts_time), 
            pos: parseInt(fields.pos, 10) 
          });
        }
        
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
        onStatus(`Analysis complete in ${probeDuration}s. Found ${keyframes.length} keyframes.`);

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

    const proc = spawn(ffmpegPath, args);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg cut failed with code ${code}`));
    });
    proc.on('error', (err) => {
      reject(new Error(`Failed to start ffmpeg: ${err.message}`));
    });
  });
}

/**
 * Main splitter.
 */
async function splitVideo(inputPath, jobDir, chunkSizeMB, onStatus) {
  try {
    const targetBytes = chunkSizeMB * 1024 * 1024;
    onStatus(`Analyzing keyframe boundaries for ${chunkSizeMB}MB precision split...`);
    
    const { keyframes, totalVideoBytes } = await probeKeyframes(inputPath, onStatus);

    const totalFileSize = fs.statSync(inputPath).size;
    const overheadRatio = totalFileSize / totalVideoBytes;

    const safetyFactor = 0.95;
    const adjustedTargetBytes = Math.floor(targetBytes / overheadRatio * safetyFactor);

    onStatus(`File: ${(totalFileSize / 1024 / 1024).toFixed(1)}MB | Overhead ratio: ${overheadRatio.toFixed(2)}x`);

    const splitPoints = calculateSplitPoints(keyframes, adjustedTargetBytes);
    onStatus(`Identified ${splitPoints.length} optimal segments. Starting precision cuts...`);

    const baseName = path.basename(inputPath, '.mp4');
    const outputFiles = [];

    for (let i = 0; i < splitPoints.length; i++) {
      const { start, end } = splitPoints[i];
      const partName = `${baseName}_part${i.toString().padStart(3, '0')}.mp4`;
      const outputPath = path.join(jobDir, partName);
      
      onStatus(`Cutting segment ${i + 1}/${splitPoints.length}...`);
      await cutSegment(inputPath, outputPath, start, end);
      
      const chunkSize = fs.statSync(outputPath).size;
      const chunkSizeMBActual = (chunkSize / 1024 / 1024).toFixed(1);
      onStatus(`✓ Segment ${i + 1}: ${chunkSizeMBActual}MB`);
      
      outputFiles.push(outputPath);
    }

    return outputFiles;

  } catch (err) {
    throw new Error(`Precision split failed: ${err.message}`);
  }
}

module.exports = { splitVideo };
