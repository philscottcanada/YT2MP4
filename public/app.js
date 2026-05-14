const urlInput       = document.getElementById('url');
const chunkSizeInput = document.getElementById('chunkSize');
const noSplitCheck   = document.getElementById('noSplit');
const outputDirInput = document.getElementById('outputDir');
const validateBtn    = document.getElementById('validateBtn');
const startBtn       = document.getElementById('startBtn');
const statusLog      = document.getElementById('statusLog');

/**
 * Toggles the chunk size input based on the "No Split" checkbox.
 */
noSplitCheck.addEventListener('change', () => {
    chunkSizeInput.disabled = noSplitCheck.checked;
    if (noSplitCheck.checked) {
        chunkSizeInput.parentElement.style.opacity = '0.5';
    } else {
        chunkSizeInput.parentElement.style.opacity = '1';
    }
});

/**
 * Opens the native directory picker via the backend.
 */
validateBtn.addEventListener('click', async () => {
    try {
        appendStatus('Opening native folder picker...', 'info');
        const response = await fetch('/api/browse-native');
        const data = await response.json();
        
        if (data.path) {
            outputDirInput.value = data.path;
            appendStatus(`Selected directory: ${data.path}`, 'info');
        } else {
            appendStatus('Folder selection cancelled.', 'info');
        }
    } catch (err) {
        appendStatus('Failed to open native picker: ' + err.message, 'error');
    }
});

/**
 * Handles the "Start Processing" button click.
 */
startBtn.addEventListener('click', async () => {
    const url = urlInput.value.trim();
    const chunkSize = parseInt(chunkSizeInput.value);
    const noSplit = noSplitCheck.checked;
    const outputDir = outputDirInput.value.trim();

    // Basic Validation
    if (!url) return appendStatus('YouTube URL is required.', 'error');
    if (!isValidYoutubeUrl(url)) return appendStatus('Invalid YouTube URL format.', 'error');
    if (!outputDir) return appendStatus('Output directory is required.', 'error');
    if (!noSplit && (!chunkSize || chunkSize <= 0)) {
        return appendStatus('Please provide a valid chunk size.', 'error');
    }

    // Reset UI
    statusLog.innerHTML = '';
    startBtn.disabled = true;
    startBtn.textContent = 'Processing...';

    // 1. Subscribe to SSE Status Updates
    const eventSource = new EventSource('/api/status');
    
    eventSource.onmessage = (event) => {
        const { message } = JSON.parse(event.data);
        
        let type = '';
        if (message.startsWith('ERROR:')) type = 'error';
        else if (message.startsWith('DONE:')) type = 'done';
        else if (message.includes('complete') || message.includes('success')) type = 'info';

        appendStatus(message, type);

        // Close connection if finished or error
        if (type === 'done' || type === 'error') {
            eventSource.close();
            startBtn.disabled = false;
            startBtn.textContent = 'Start Processing';
        }
    };

    eventSource.onerror = (err) => {
        appendStatus('Lost connection to progress stream.', 'error');
        eventSource.close();
        startBtn.disabled = false;
        startBtn.textContent = 'Start Processing';
    };

    // 2. Trigger the Job
    try {
        const response = await fetch('/api/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, chunkSizeMB: chunkSize, noSplit, outputDir })
        });

        const result = await response.json();
        if (response.status !== 200) {
            appendStatus(result.error || 'Server error occurred.', 'error');
            eventSource.close();
            startBtn.disabled = false;
            startBtn.textContent = 'Start Processing';
        }
    } catch (err) {
        appendStatus('Failed to communicate with server: ' + err.message, 'error');
        eventSource.close();
        startBtn.disabled = false;
        startBtn.textContent = 'Start Processing';
    }
});

/**
 * Utility: Appends a status message to the UI terminal.
 */
function appendStatus(message, type = '') {
    const div = document.createElement('div');
    if (type) div.className = type;
    div.textContent = message;
    statusLog.appendChild(div);
    statusLog.scrollTop = statusLog.scrollHeight;
}

/**
 * Utility: Checks if a string looks like a YouTube URL.
 */
function isValidYoutubeUrl(url) {
    const regex = /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\/.+$/;
    return regex.test(url);
}
