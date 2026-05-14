# Product Requirements Document (PRD)
## YouTube to MP4 Downloader & File Splitter

**Version:** 1.0  
**Date:** April 5, 2026  
**Status:** Draft  

---

## 1. Overview

### 1.1 Purpose

This document defines the requirements for a local desktop web application that allows a user to download a YouTube video as an MP4 file and optionally split it into smaller chunks of a user-defined size. The application is designed to address upload limitations imposed by third-party websites that do not accept YouTube URLs or files larger than a specified size (e.g., 200 MB).

### 1.2 Problem Statement

Many content management platforms and upload portals:

- Do not accept raw YouTube URLs as video input.
- Enforce strict file size limits (e.g., 200 MB per upload).

Users need a simple, local tool to:

1. Download a YouTube video as an MP4 file.
2. Optionally split the video into smaller, upload-friendly chunks.
3. Package the resulting files into a ZIP archive.
4. Save everything to a user-chosen directory on their local machine.

### 1.3 Solution Summary

A locally-run Node.js application with an HTML/CSS/JavaScript frontend that:

- Accepts a YouTube URL as input.
- Downloads the video as an MP4 using `yt-dlp`.
- Optionally splits the video into fixed-size chunks using `ffmpeg`.
- Packages the output files into a ZIP archive.
- Saves the ZIP to a user-selected output directory.

---

## 2. Goals and Non-Goals

### 2.1 Goals

- Provide a clean, intuitive local web UI for non-technical users.
- Support YouTube video downloads via `yt-dlp`.
- Allow users to split videos into chunks of a specified size (in MB).
- Allow users to skip chunking and download a single MP4 file.
- Package all output files into a single ZIP file.
- Save the ZIP file to a user-specified local directory.
- Show real-time progress feedback during download and processing.

### 2.2 Non-Goals

- This is **not** a cloud-hosted SaaS application.
- This application does **not** handle playlists or batch downloads (v1.0).
- This application does **not** support video format conversion beyond MP4.
- This application does **not** handle DRM-protected content.
- This application does **not** upload files to third-party websites.

---

## 3. User Stories

| ID | As a... | I want to... | So that... |
|----|---------|--------------|------------|
| US-01 | User | Paste a YouTube URL into the app | The app can identify and download the correct video |
| US-02 | User | Specify a maximum chunk size in MB | Each output file stays within my upload platform's size limit |
| US-03 | User | Choose a local output directory | My files are saved where I want them |
| US-04 | User | Check a "No Split" checkbox | I can download a single MP4 without splitting |
| US-05 | User | Have the chunk size field disabled when "No Split" is checked | I am not confused by irrelevant inputs |
| US-06 | User | Click a "Start" button to begin processing | The app downloads, splits, and packages my video |
| US-07 | User | See real-time progress feedback | I know the app is working and how far along it is |
| US-08 | User | Receive a single ZIP file in my chosen directory | I can easily manage and upload the output files |
| US-09 | User | See clear error messages | I understand what went wrong and can correct it |

---

## 4. Functional Requirements

### 4.1 User Interface (Frontend — HTML/CSS/JavaScript)

#### 4.1.1 Input Fields

| Field | Type | Description |
|-------|------|-------------|
| YouTube URL | Text input | Accepts a full YouTube video URL (e.g., `https://www.youtube.com/watch?v=P-Fmo_CCIbY`) |
| Chunk Size (MB) | Number input | Specifies the maximum size of each output file chunk (default: 200 MB) |
| No Split | Checkbox | When checked, skips splitting and outputs a single MP4 file |
| Output Directory | Text input + Browse button | Allows the user to type or browse for a local directory path |

#### 4.1.2 Controls

| Control | Description |
|---------|-------------|
| Start Button | Initiates the download and processing workflow |
| Browse Button | Opens a directory picker dialog (via Electron dialog or `showDirectoryPicker` API) |

#### 4.1.3 Behavior Rules

- **Chunk Size field** must be disabled and visually grayed out when the "No Split" checkbox is checked.
- **Chunk Size field** must be re-enabled when the "No Split" checkbox is unchecked.
- **Start button** must be disabled if required fields (URL, Output Directory) are empty.
- The URL input should be validated on submission to confirm it is a recognizable YouTube URL format.

#### 4.1.4 Progress & Status

- A progress/status area must be displayed below the controls.
- Status messages must update in real time to reflect:
  - Download in progress (with % if available)
  - Splitting in progress
  - ZIP packaging in progress
  - Completion with output file path
  - Any errors encountered

### 4.2 Backend (Node.js)

#### 4.2.1 API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/start` | POST | Accepts job parameters and starts the download/split/zip workflow |
| `/api/status` | GET (SSE) | Streams real-time status updates to the frontend via Server-Sent Events |
| `/api/browse` | GET | Opens a native OS directory picker and returns the selected path |

#### 4.2.2 Download

- Use `yt-dlp` (a maintained fork of `youtube-dl`) to download the YouTube video.
- Download the best available MP4 format, or remux to MP4 if the best stream is in a different container.
- Save the downloaded file to a temporary working directory.

**Recommended `yt-dlp` flags:**
```
yt-dlp -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" \
       --merge-output-format mp4 \
       -o "<temp_dir>/%(title)s.%(ext)s" \
       <youtube_url>
```

#### 4.2.3 Splitting

- If the "No Split" option is **not** selected:
  - Use `ffmpeg` to split the downloaded MP4 into sequential chunks.
  - Each chunk must not exceed the user-specified size in MB.
  - Splitting must use **stream copy** (`-c copy`) to avoid re-encoding and preserve quality.
  - The last chunk may be smaller than the specified chunk size (remainder behavior is expected).
  - Output chunk files must be named sequentially (e.g., `video_part001.mp4`, `video_part002.mp4`).

**Recommended `ffmpeg` splitting strategy:**

Use byte-based segment splitting via `segment_size` in the `segment` muxer, or calculate time-based segments from bitrate. The preferred approach is:

```
ffmpeg -i input.mp4 -c copy -f segment \
       -segment_size <bytes> \
       -reset_timestamps 1 \
       output_part%03d.mp4
```

> **Note:** `ffmpeg`'s `-segment_size` splits by bytes at keyframe boundaries, so individual chunk sizes may vary slightly. This is expected behavior and acceptable.

- If the "No Split" option **is** selected:
  - Skip the splitting step entirely.
  - Pass the single downloaded MP4 directly to the ZIP packaging step.

#### 4.2.4 ZIP Packaging

- Use Node.js's `archiver` package (or equivalent) to create a ZIP archive containing all output files (chunks or single file).
- Name the ZIP file after the video title (sanitized for filesystem safety), e.g., `My_Video_Title.zip`.
- Save the ZIP file to the user-specified output directory.
- Delete the temporary working directory and its contents after successful ZIP creation.

#### 4.2.5 Error Handling

The backend must handle and report errors for the following scenarios:

| Scenario | Expected Behavior |
|----------|------------------|
| Invalid or unreachable YouTube URL | Return descriptive error to frontend |
| `yt-dlp` not installed or not in PATH | Return installation guidance message |
| `ffmpeg` not installed or not in PATH | Return installation guidance message |
| Output directory does not exist or is not writable | Return descriptive error |
| Disk space insufficient | Catch and report write errors |
| Download interrupted | Report failure and clean up temp files |
| Chunk size is 0 or negative | Validate on frontend and backend |

---

## 5. Technical Architecture

### 5.1 Technology Stack

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| Frontend | HTML5, CSS3, JavaScript (Vanilla) | Simple, no framework dependencies; easy to maintain |
| Backend | Node.js (Express.js) | Lightweight HTTP server; excellent child process support for `yt-dlp` and `ffmpeg` |
| Video Download | `yt-dlp` (system binary) | Actively maintained, superior to `youtube-dl`; supports modern YouTube formats |
| Video Processing | `ffmpeg` (system binary) | Industry standard for video splitting and stream copying |
| ZIP Creation | `archiver` npm package | Reliable, streaming ZIP creation in Node.js |
| Progress Streaming | Server-Sent Events (SSE) | Simple one-way real-time communication; no WebSocket overhead needed |
| Directory Picker | Node.js + `open-file-dialog` or Electron (optional) | For native OS folder selection |

### 5.2 System Dependencies (Must Be Pre-Installed)

The following tools must be installed on the user's system and accessible via PATH:

| Tool | Purpose | Install Reference |
|------|---------|------------------|
| Node.js (v18+) | Backend runtime | https://nodejs.org |
| `yt-dlp` | YouTube download | https://github.com/yt-dlp/yt-dlp |
| `ffmpeg` | Video splitting | https://ffmpeg.org/download.html |

### 5.3 Application Flow

```
User Input (URL + Options)
        |
        v
[Frontend] POST /api/start
        |
        v
[Backend] Validate inputs
        |
        v
[Backend] Run yt-dlp → Download MP4 to temp dir
        |
        v
[Backend] Is "No Split" selected?
        |                     |
       YES                   NO
        |                     |
        v                     v
   Skip splitting     Run ffmpeg segmentation
        |                     |
        v                     v
[Backend] Package all files → ZIP
        |
        v
[Backend] Save ZIP to output directory
        |
        v
[Backend] Clean up temp directory
        |
        v
[Frontend] Display success + output path
```

### 5.4 Directory Structure

```
youtube-splitter/
├── package.json
├── server.js              # Express backend
├── public/
│   ├── index.html         # Main UI
│   ├── style.css          # Styles
│   └── app.js             # Frontend JavaScript
├── utils/
│   ├── downloader.js      # yt-dlp wrapper
│   ├── splitter.js        # ffmpeg wrapper
│   └── zipper.js          # archiver wrapper
└── temp/                  # Temporary working directory (auto-created, auto-deleted)
```

---

## 6. UI/UX Design Requirements

### 6.1 Layout

The UI should be a single-page application with a clean, minimal design:

- **Header:** Application title and brief description.
- **Form Section:**
  - YouTube URL input (full width).
  - Row with: Chunk Size input (left) + "No Split" checkbox (right).
  - Output Directory input + Browse button.
  - Start button (full width, prominent).
- **Status Section:**
  - Status/progress log area (scrollable, monospaced font).
  - Optional progress bar for download percentage.

### 6.2 Interaction Design

- When "No Split" is checked, the Chunk Size input must visually indicate it is disabled (grayed out, cursor: not-allowed).
- The Start button should change state during processing (e.g., "Processing…" text, disabled) to prevent duplicate submissions.
- Status messages should auto-scroll to the latest entry.
- On completion, display the full path of the output ZIP file with a success highlight.

### 6.3 Validation

| Field | Validation Rule |
|-------|----------------|
| YouTube URL | Required; must match YouTube URL pattern |
| Chunk Size | Required (if No Split unchecked); must be a positive integer > 0 |
| Output Directory | Required; must be a non-empty string |

---

## 7. Non-Functional Requirements

| Requirement | Detail |
|-------------|--------|
| Platform | Must run on Windows, macOS, and Linux |
| Performance | Should not re-encode video; use stream copy to preserve quality and speed |
| Privacy | All processing is local; no data is sent to any external server by the application itself |
| File Cleanup | Temporary files must be deleted after successful ZIP creation |
| Usability | Must be operable by non-technical users with minimal setup |
| Error Recovery | Failed jobs must not leave orphaned temp files |

---

## 8. Out of Scope (Future Versions)

The following features are explicitly **not** in scope for v1.0 but may be considered for future releases:

- Playlist/batch download support
- Format selection (e.g., 1080p vs 720p vs 480p)
- Audio-only download (MP3/AAC)
- Cloud storage integration (Google Drive, Dropbox)
- Scheduled/queued downloads
- Electron packaging for true desktop app distribution
- Upload directly to third-party websites

---

## 9. Open Questions

| # | Question | Owner |
|---|----------|-------|
| 1 | Should the app support a custom output filename (instead of auto-deriving from video title)? | Product |
| 2 | Should chunk numbering restart at 1 for each job, or use a timestamp-based scheme? | Engineering |
| 3 | Is a native directory picker required, or is a typed path input acceptable for v1? | UX |
| 4 | Should the app retain a history/log of past jobs? | Product |
| 5 | What is the target OS priority (Windows first, macOS first, cross-platform from day one)? | Engineering |

---

## 10. Acceptance Criteria

| ID | Criteria |
|----|---------|
| AC-01 | User can enter a YouTube URL and it is validated before processing begins |
| AC-02 | User can specify a chunk size in MB and the output files do not exceed that size |
| AC-03 | When "No Split" is checked, the chunk size input is disabled and no splitting occurs |
| AC-04 | User can select an output directory and all output is saved there |
| AC-05 | A ZIP file containing all output MP4 files is created in the output directory |
| AC-06 | Real-time status updates are displayed during download, splitting, and packaging |
| AC-07 | Temp files are cleaned up after job completion (success or failure) |
| AC-08 | Clear error messages are shown for invalid inputs or processing failures |
| AC-09 | The application runs without modification on Windows, macOS, and Linux |

---

*End of Document*
