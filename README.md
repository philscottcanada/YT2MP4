# YT2MP4-Vibe 🎬

A powerful, local desktop web application to download YouTube videos as MP4 files and optionally split them into smaller chunks for easier uploading.

## 🚀 Features

- **Download YouTube Videos**: High-quality MP4 downloads using `yt-dlp`.
- **Smart File Splitting**: Split large videos into chunks of user-defined sizes (e.g., 200MB) using `ffmpeg` stream copying (no quality loss!).
- **ZIP Packaging**: Automatically packages all output files into a single ZIP archive.
- **Real-time Progress**: Live status updates via Server-Sent Events (SSE).
- **Clean UI**: Modern, intuitive interface for seamless interaction.
- **Privacy Focused**: Everything happens locally on your machine.

## 🛠️ Prerequisites

Before running the application, ensure you have the following installed:

1.  **Node.js** (v18 or higher)
2.  **yt-dlp**: [Installation Guide](https://github.com/yt-dlp/yt-dlp)
3.  **ffmpeg**: [Download ffmpeg](https://ffmpeg.org/download.html)

## 📦 Installation

1.  Clone the repository:
    ```bash
    git clone https://github.com/philscottcanada/YT2MP4-Vibe.git
    cd YT2MP4-Vibe
    ```

2.  Install dependencies:
    ```bash
    npm install
    ```

## 🏃 Usage

1.  Start the server:
    ```bash
    npm start
    ```
2.  Open your browser and navigate to `http://localhost:3000`.
3.  Paste a YouTube URL, set your preferred chunk size (or choose "No Split"), select an output directory, and hit **Start**.

## 📂 Project Structure

- `server.js`: Express backend server.
- `public/`: Frontend assets (HTML, CSS, JS).
- `utils/`: Core logic for downloading, splitting, and zipping.
- `temp/`: Temporary working directory (auto-managed).

## 📄 License

MIT
