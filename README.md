# minReader

A minimal, distraction-free, 100% Python **PDF & EPUB read-along web application** powered by [**Kyutai Pocket TTS**](https://github.com/kyutai-labs/pocket-tts) (fast, expressive, CPU-native 100M-parameter TTS with voice cloning) and any **OpenAI-compatible Vision-Language Model API** (defaulting to a local [**llama.cpp**](https://github.com/ggml-org/llama.cpp) server) for clean PDF-to-Markdown parsing and optional translation.

## Features

- **Real-time 60fps Word Highlighting:** Smoothly tracks spoken words in sync with Pocket TTS audio (`requestAnimationFrame` runs only while playing for 0% idle CPU) and auto-scrolls the active word into view.
- **Interactive Seeking:** Click any word to jump playback immediately, or step word-by-word / sentence-by-sentence with keyboard shortcuts.
- **VLM → Markdown PDF Parsing:** Sends rendered PDF pages to any OpenAI-compatible vision endpoint (local `llama-server`, Gemini, OpenRouter, Groq, etc.) to produce clean Markdown with headings, bold/italic, inline `code`, lists, tables, callout blockquotes, and fenced code blocks. Blank pages are detected locally and skipped with zero API calls.
- **Code-Aware Read-Along:** Fenced code blocks and standalone code lines are rendered cleanly on screen with monospace styling while **automatically skipped by TTS**, so technical books read smoothly without narrating raw syntax.
- **Inline Images & Figure Captions:** Extracts and displays embedded images from both PDFs (decoded to browser-safe RGB PNGs, ordered top-to-bottom) and EPUBs inline with their aligned figure captions.
- **Grouped Chapter Sidebar:** Automatically groups PDF pages into collapsible chapter dropdowns from the PDF Table of Contents (or 10-page sections when no TOC exists)—never a flat `Page 1..400` list. Single-page chapters render directly without a dropdown, and live `●`/`○` dots show which pages are parsed.
- **Fast Startup + Live Priority Queue:** Parses pages in parallel (`MINREADER_VLM_PARALLEL`, default `2`) using a priority queue centered on your current reading position, with a live header queue indicator (`[ ● 5  ● 6 ‹‹ 7 ‹ 8 ]`) that dynamically re-orders as you navigate and preempts speculative background pages when you jump to an unparsed page or run a word lookup—plus an optional **Background-parse full book** toggle in the Tune panel (off by default) to steadily parse the entire PDF in the background.
- **Local Dictionary & "Explain This":** Double-click any word (or drag-select any phrase/code snippet → `✦ Explain`) for an instant context-aware definition or plain-English explanation from your already-running local `llama-server` / vision API.
- **In-Book Search:** Press `/` or `Ctrl+K` (or use the sidebar search box) to search across all parsed pages/chapters with highlighted snippets and instant jump-to-match.
- **Hardcover.app Sync (Optional):** Paste your personal API token from `hardcover.app/settings` (or set `MINREADER_HARDCOVER_TOKEN`) to auto-link books on open, auto-resume to your saved Hardcover page, and sync progress (`Currently Reading` / page % / `Finished`) when you pause TTS, finish a page/chapter, or click **Sync Now** (zero API calls while scrolling).
- **SHA-256 Parsed-Book Caching:** Caches each book in `~/.cache/minreader/books/{sha256}/` (`original.json`, `{lang}.json`, optional `hardcover.json`, and `media/`) so reopening, switching languages, or deleting a book's cache is instant—with **no duplicated book files**, **no audio disk cache**, and **no local reading-position persistence**.
- **Built-In + Zero-Shot Cloned Voices:** Includes Pocket TTS's 8 built-in voices (`alba`, `marius`, `javert`, `jean`, `fantine`, `cosette`, `eponine`, `azelma`) plus instant voice cloning from any `.wav` / `.mp3` / `.flac` / `.safetensors` voice prompt dropped into `~/.cache/minreader/voices/`.
- **Clean Reading UI:** Built with NiceGUI; includes **Continuous Scroll** (default) or **Page** view (with full-height left/right tap zones), **Focus Mode** (`F`), **20 color schemes** (Dark, OLED Black, Light, Sepia, Gruvbox Dark/Light, Catppuccin Mocha/Macchiato/Latte, Tokyo Night, Nord, Dracula, One Dark, Monokai Pro, Solarized Dark/Light, Rosé Pine, Everforest, Kanagawa, Ayu Mirage), an **`Aa` Typography & Layout popover** (curated + local system fonts, 1px sizing, column width, line spacing, alignment, book-indent paragraphs, and fluid **2-Page Spread**), and `0.75x`–`2.0x` playback speeds.

---

## Prerequisites

- **Python 3.10–3.13** *(3.12 recommended)*
- **[`uv`](https://docs.astral.sh/uv/)** (recommended) or `pip`
- **For PDF files:** An OpenAI-compatible vision API endpoint exposing `/v1/chat/completions`—e.g. a local `llama.cpp` vision server (`llama-server`, default `http://localhost:9000`) or a cloud provider. EPUB files work offline with no vision server.

---

## Installation

### Option 1: Using `uv` (Recommended)

```bash
git clone https://github.com/danno99/minReader.git
cd minReader

uv venv --python 3.12
uv pip install -r pyproject.toml --extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match
```

### Option 2: Using `pip`

```bash
git clone https://github.com/danno99/minReader.git
cd minReader

python3.12 -m venv .venv
source .venv/bin/activate
pip install . --extra-index-url https://download.pytorch.org/whl/cpu
```

> **First run note:** On first launch, Pocket TTS downloads its ~100M-parameter model weights from Hugging Face automatically. (For custom `.wav` voice cloning, accept Kyutai's terms on Hugging Face and paste a Read token into the sidebar **Tune → Pocket TTS** panel or set `HF_TOKEN`.)

---

## Vision API Setup (for PDFs)

By default, minReader connects to a local `llama-server` on port `9000`:

```bash
# Recommended all-rounder: Qwen3-VL-8B (~7–8 GB VRAM, 2 parallel slots × 16k context)
llama-server -hf unsloth/Qwen3-VL-8B-Instruct-GGUF:Q4_K_M --port 9000 --ctx-size 32768 --parallel 2

# Lighter / faster: Qwen3-VL-4B (~4–5 GB VRAM)
llama-server -hf unsloth/Qwen3-VL-4B-Instruct-GGUF:Q4_K_M --port 9000 --ctx-size 32768 --parallel 2
```

- **Choosing a local model:** Any vision-capable model works—either a dedicated VL model (**Qwen3-VL-8B** / **Qwen3-VL-4B**) or a natively multimodal model with its `mmproj` loaded (e.g., **Qwen4-35B-A3B** via `llama-server` router). Specialized PDF-to-Markdown GGUF models like **olmOCR-2-7B** or **Nanonets-OCR2-3B** also work as drop-in replacements (though pure OCR models may ignore custom `[[FIGURE]]` placement and translation prompts). Reasoning/thinking is automatically disabled on API calls (`chat_template_kwargs: {"enable_thinking": false}`, with automatic fallback for strict cloud APIs).
- **Cloud OpenAI-compatible APIs & llama-server router:** Point minReader at Gemini, OpenRouter, Groq, or a local `llama-server` router via the sidebar **Tune** panel or `MINREADER_VLM_URL`, `MINREADER_VLM_MODEL`, and `MINREADER_VLM_API_KEY`.

---

## Running minReader

```bash
# Linux / macOS
.venv/bin/python main.py

# Windows (PowerShell / CMD)
.venv\Scripts\python.exe main.py
```

Then open **http://127.0.0.1:7777** in your browser.

### CLI Options & Environment Variables

| CLI Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--host` | `MINREADER_HOST` | `127.0.0.1` | Host interface to bind |
| `--port` | `MINREADER_PORT` | `7777` | Port for the web UI |
| `--vlm-url` | `MINREADER_VLM_URL` | `http://localhost:9000` | OpenAI-compatible vision API base URL |
| — | `MINREADER_VLM_MODEL` | *(empty)* | Vision model name (optional for local `llama-server`) |
| — | `MINREADER_VLM_API_KEY` | *(empty)* | Bearer API key for cloud providers (Gemini, OpenRouter, Groq, etc.) |
| — | `MINREADER_DATA_DIR` | `~/.cache/minreader` | Root directory for all persisted data (cache, voices, settings) |
| — | `MINREADER_CACHE_DIR` | `~/.cache/minreader/books` | Directory for SHA-256 parsed-book JSON cache |
| — | `MINREADER_VOICES_DIR` | `~/.cache/minreader/voices` | Optional custom `.wav`/`.mp3`/`.safetensors` voice prompts for Pocket TTS |
| — | `HF_TOKEN` | *(empty)* | Optional Hugging Face token for Pocket TTS voice cloning (can also be set in the Tune panel) |
| — | `MINREADER_SETTINGS_PATH` | `~/.cache/minreader/settings.json` | Persisted UI & playback preferences |
| — | `MINREADER_VLM_PARALLEL` | `2` | Max concurrent PDF page requests to `llama-server` |
| — | `MINREADER_HARDCOVER_TOKEN` | *(empty)* | Optional Hardcover.app Bearer token for reading progress sync |
| `--open` | — | `false` | Open the app in your default browser on startup |

Example:
```bash
.venv/bin/python main.py --port 7777 --vlm-url http://localhost:9000 --open
```

---

## Running with Docker / Podman

```bash
# Docker
docker compose up -d --build

# Rootless Podman
podman-compose up -d --build
```

Then open **http://127.0.0.1:7777**.

### How Caching Works in a Container
`docker-compose.yml` mounts a single host directory (`:z` for SELinux compatibility) so nothing is lost when you rebuild or restart the container:
- **`~/.cache/minreader` → `/data/cache`**: Persists `settings.json` (including your Hugging Face / Hardcover tokens), parsed books (`books/`), extracted images (`media/`), Pocket TTS model weights (`huggingface/` via `HF_HOME`), and custom voice `.wav` prompts (`voices/`), shared with non-container runs.

> **Connecting to `llama-server` on your host:** `docker-compose.yml` uses `network_mode: host` with `MINREADER_VLM_URL=http://localhost:9000`, so Podman/Docker reaches your local `llama-server` directly without extra port or firewall configuration.

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Step highlight & playback to previous / next word |
| `Shift + ←` / `Shift + →` | Jump to previous / next sentence |
| `[` / `]` | Jump to previous / next page or chapter |
| `/` or `Ctrl + K` | Open in-book search across parsed pages/chapters |
| `F` / `Esc` | Toggle / exit Focus Mode (auto-hides header & controls until mouse moves) |
| **Click any word** | Jump highlight & playback directly to that word |
| **Double-click word**, **Select text**, or **`Alt + Click`** | Local Dictionary / **Explain This** via your configured LLM/VLM |

---

## Adding More Voices (Pocket TTS Voice Cloning)

The 8 built-in Pocket TTS voices (`alba`, `marius`, `javert`, `jean`, `fantine`, `cosette`, `eponine`, `azelma`) work out of the box with no Hugging Face login.

To use custom `.wav` voices (or Kyutai's official voice pack):

1. **Accept the model terms (one-time):** Visit [huggingface.co/kyutai/pocket-tts](https://huggingface.co/kyutai/pocket-tts) and click **Agree**.
2. **Add a Hugging Face Read token:** Create a free Read token at [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens) (`hf_...`), paste it into the sidebar **Tune → Pocket TTS → HF Token** field, and click **Test** to verify access to the voice-cloning weights (persisted in `settings.json`, works both locally and in Docker/Podman — or pass `HF_TOKEN=hf_...` as an env var).
3. **Drop `.wav` files into `~/.cache/minreader/voices/`:** Any clean 5–15 second `.wav` file placed there appears in the voice selector after refreshing the browser.

To download Kyutai's official `.wav` voice pack (`kyutai/tts-voices`) cleanly without `git-lfs` pointer issues:

```bash
uvx --from huggingface-hub hf download kyutai/tts-voices --include "*.wav" --local-dir /tmp/tts-voices
find /tmp/tts-voices -name "*.wav" -exec cp {} ~/.cache/minreader/voices/ \;
```

*(Note: only copy `.wav` files—skip `.safetensors` files from `kyutai/tts-voices`, which are for Kyutai's larger 1.6B model, and avoid raw `git clone` without `git-lfs` or saving `/blob/main/` HTML links.)*

---

## Caching & Storage

Everything persisted lives under `~/.cache/minreader/` (on Windows: `%USERPROFILE%\.cache\minreader\`):
- **`settings.json`** — UI & playback preferences (reading position is never persisted).
- **`books/{sha256}/`** — Self-contained folder per book holding `original.json`, any translated `{lang}.json`, optional `hardcover.json`, and `media/` for extracted images (delete one folder to clean up a book completely; source `.pdf`/`.epub` files are never duplicated).
- **`voices/`** — Optional custom `.wav`/`.mp3`/`.flac`/`.safetensors` voice prompts for Pocket TTS zero-shot cloning.
- **TTS audio** — Content-hashed in-memory LRU cache only (never written to disk, safe across re-parses and language switches).

---

## Project Structure

```text
.
├── main.py                  # NiceGUI web app, playback state, priority parse queue, settings, HTTP routes
├── static/
│   ├── reader.css           # 20 color schemes, fluid Markdown & typography styles, tap zones & floating controls
│   └── reader.js            # 60fps audio-driven word highlight sync, O(log N) lazy scroll, Focus Mode, lookup trigger
├── parser.py                # PDF (OpenAI-compatible VLM → Markdown + PyMuPDF images), EPUB (ebooklib), SHA-256 cache
├── tts.py                   # Kyutai Pocket TTS wrapper, voice-state caching, word timings, in-memory LRU cache
├── hardcover.py             # Optional async Hardcover.app GraphQL client (book linking & reading progress sync)
├── models.py                # Dataclasses & JSON serialization (Book, Chapter, Sentence, Word, MediaItem, WordTiming)
├── tests/
│   └── test_core.py         # Unit tests for serialization, chapter grouping, caching, Markdown spans, and TTS text rules
├── .github/workflows/
│   └── test.yml             # GitHub Actions CI running unit tests on push/PR
├── Dockerfile               # Container image using uv layer caching
├── docker-compose.yml       # Linux Docker & rootless Podman compose setup (host network + single cache mount)
└── pyproject.toml           # Project metadata & dependencies
```

---

## Running Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
```
