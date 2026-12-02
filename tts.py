"""Kokoro-ONNX TTS engine wrapper, phoneme-weighted word timestamps, and LRU audio cache."""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import os
import re
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import httpx
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

from models import CACHE_ROOT, Sentence, WordTiming

logger = logging.getLogger(__name__)
logging.getLogger("phonemizer").setLevel(logging.ERROR)

MODELS_DIR = Path(
    os.environ.get("MINREADER_MODELS_DIR", str(CACHE_ROOT / "models"))
)
CUSTOM_VOICES_DIR = MODELS_DIR.parent / "voices"
MODEL_FILENAME = "kokoro-v1.0.onnx"
VOICES_FILENAME = "voices-v1.0.bin"
DEFAULT_VOICE = "am_michael"

MODEL_URLS = {
    MODEL_FILENAME: (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/kokoro-v1.0.onnx"
    ),
    VOICES_FILENAME: (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/voices-v1.0.bin"
    ),
}

_PUNCT_PAUSE_WEIGHTS = {
    ",": 2.2,
    ";": 2.8,
    ":": 2.5,
    "—": 2.5,
    "–": 2.0,
    ".": 3.2,
    "!": 3.2,
    "?": 3.4,
    "…": 3.5,
}
_STRIP_PUNCT_RE = re.compile(r"^[^\w]+|[^\w]+$")
_SPACED_DASH_RE = re.compile(r"\s+--?\s+")
_EMPTY_PARENS_RE = re.compile(r"(?<=\w)\(\)")
_DOTTED_IDENT_RE = re.compile(r"(?<=[A-Za-z_])\.(?=[A-Za-z_])")


def _prepare_spoken_text(text: str) -> str:
    """Normalize punctuation for natural Kokoro prosody without altering displayed text."""
    out = _SPACED_DASH_RE.sub(" — ", text)
    out = _EMPTY_PARENS_RE.sub("", out)
    out = _DOTTED_IDENT_RE.sub(" dot ", out)
    return out


@dataclass(slots=True)
class SynthesizedSentence:
    """Cached synthesis result for a single sentence."""

    cache_key: str
    book_id: str
    chapter_id: int
    sentence_id: int
    voice: str
    speed: float
    wav_bytes: bytes
    duration_sec: float
    timings: list[WordTiming]


def make_cache_key(
    book_id: str,
    chapter_id: int,
    sentence_id: int,
    voice: str,
    speed: float,
    text: str = "",
) -> str:
    raw = f"{book_id}:{chapter_id}:{sentence_id}:{voice}:{speed:.2f}:{text}"
    return hashlib.sha1(raw.encode()).hexdigest()[:16]


def ensure_models(models_dir: Path = MODELS_DIR) -> tuple[Path, Path]:
    """Ensure kokoro-v1.0.onnx and voices-v1.0.bin exist locally, downloading if missing."""
    models_dir.mkdir(parents=True, exist_ok=True)
    for filename, url in MODEL_URLS.items():
        dest = models_dir / filename
        if dest.exists() and dest.stat().st_size > 0:
            continue
        logger.info("Downloading %s from %s ...", filename, url)
        part = dest.with_suffix(dest.suffix + ".part")
        try:
            with httpx.stream("GET", url, follow_redirects=True, timeout=180.0) as resp:
                resp.raise_for_status()
                with part.open("wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                        f.write(chunk)
            part.replace(dest)
            logger.info("Downloaded %s (%d bytes)", filename, dest.stat().st_size)
        except Exception as exc:
            part.unlink(missing_ok=True)
            raise RuntimeError(
                f"Failed to download {filename} from {url}. "
                f"Please download {MODEL_FILENAME} and {VOICES_FILENAME} manually into {models_dir}."
            ) from exc

    return models_dir / MODEL_FILENAME, models_dir / VOICES_FILENAME


class KokoroTTSEngine:
    """Thread-safe Kokoro-ONNX wrapper with LRU caching and background pre-fetching."""

    def __init__(self, models_dir: Path = MODELS_DIR, max_cache_size: int = 64) -> None:
        self._models_dir = models_dir
        self._max_cache_size = max_cache_size
        self._kokoro: Kokoro | None = None
        self._init_lock = threading.Lock()
        self._synth_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        self._cache: OrderedDict[str, SynthesizedSentence] = OrderedDict()
        self._in_flight: set[str] = set()
        self._custom_voices: dict[str, np.ndarray] = {}
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="kokoro-tts")

    @property
    def is_loaded(self) -> bool:
        return self._kokoro is not None

    def load(self) -> Kokoro:
        """Load the Kokoro-ONNX model once (downloads model files if missing)."""
        if self._kokoro is not None:
            return self._kokoro
        with self._init_lock:
            if self._kokoro is None:
                model_path, voices_path = ensure_models(self._models_dir)
                self._kokoro = Kokoro(str(model_path), str(voices_path))
        return self._kokoro

    def _load_custom_voices(self) -> dict[str, np.ndarray]:
        """Scan ~/.cache/minreader/voices for .npy style embeddings and cache them in memory."""
        custom: dict[str, np.ndarray] = {}
        if CUSTOM_VOICES_DIR.is_dir():
            for npy_path in sorted(CUSTOM_VOICES_DIR.glob("*.npy")):
                try:
                    custom[npy_path.stem] = np.asarray(np.load(npy_path), dtype=np.float32)
                except Exception as exc:
                    logger.warning("Skipping invalid custom voice %s: %s", npy_path, exc)
        self._custom_voices = custom
        return custom

    def get_voices(self) -> list[str]:
        """Return available built-in and custom (.npy) Kokoro voice names."""
        kokoro = self.load()
        built_in = set(kokoro.get_voices())
        custom = set(self._load_custom_voices().keys())
        return sorted(built_in | custom)

    def get_cached(self, cache_key: str) -> SynthesizedSentence | None:
        """Retrieve a cached synthesized sentence by its URL cache_key."""
        with self._cache_lock:
            item = self._cache.get(cache_key)
            if item is not None:
                self._cache.move_to_end(cache_key)
            return item

    def _put_cache(self, item: SynthesizedSentence) -> None:
        with self._cache_lock:
            self._cache[item.cache_key] = item
            self._cache.move_to_end(item.cache_key)
            while len(self._cache) > self._max_cache_size:
                self._cache.popitem(last=False)

    def _word_weight(self, kokoro: Kokoro, word_text: str) -> float:
        """Estimate relative duration weight for a word using phonemes + punctuation pause."""
        if word_text in ("-", "--", "—", "–"):
            return 2.4
        clean = _STRIP_PUNCT_RE.sub("", word_text)
        phoneme_len = 0.0
        if clean:
            try:
                tokenizer = getattr(kokoro, "tokenizer", None)
                if tokenizer is not None and hasattr(tokenizer, "phonemize"):
                    phonemes = tokenizer.phonemize(clean, lang="en-us")
                    phoneme_len = float(len(phonemes.strip()))
            except Exception:
                phoneme_len = 0.0
        if phoneme_len <= 0.0:
            phoneme_len = max(1.0, float(len(clean) or len(word_text)))

        # Add a small pause weight for trailing punctuation.
        pause = 0.0
        stripped_end = word_text.rstrip("\"'”’)]")
        if stripped_end:
            pause = _PUNCT_PAUSE_WEIGHTS.get(stripped_end[-1], 0.0)

        # Base articulatory floor so very short words ("a", "I") still get visible highlight time.
        return max(1.2, phoneme_len) + pause

    def _align_model_timings(
        self,
        sentence: Sentence,
        spoken_timings: list,
        duration_sec: float,
    ) -> list[WordTiming] | None:
        """Align phoneme-level Timing objects from kokoro.create_timed() to sentence words."""
        words = sentence.words
        if not words or not spoken_timings:
            return None

        # Group contiguous non-whitespace phoneme timings into word spans.
        spans: list[tuple[float, float]] = []
        cur_start: float | None = None
        cur_end: float = 0.0
        for item in spoken_timings:
            ph = str(getattr(item, "phoneme", getattr(item, "token", "")))
            st = float(getattr(item, "start", 0.0))
            en = float(getattr(item, "end", st))
            if ph.isspace() or not ph:
                if cur_start is not None:
                    spans.append((cur_start, cur_end))
                    cur_start = None
            else:
                if cur_start is None:
                    cur_start = st
                cur_end = max(cur_end, en)
        if cur_start is not None:
            spans.append((cur_start, cur_end))

        if len(spans) != len(words):
            return None

        timings: list[WordTiming] = []
        cursor = 0.0
        for idx, (word, (_st, en)) in enumerate(zip(words, spans)):
            end = duration_sec if idx == len(words) - 1 else min(duration_sec, max(cursor + 0.02, en))
            timings.append(WordTiming(word_id=word.word_id, start_sec=cursor, end_sec=end))
            cursor = end
        return timings

    def _compute_word_timings(
        self,
        kokoro: Kokoro,
        sentence: Sentence,
        duration_sec: float,
    ) -> list[WordTiming]:
        """Compute monotonic, contiguous word timestamps summing to exact audio duration."""
        words = sentence.words
        if not words:
            return []

        weights = [self._word_weight(kokoro, w.text) for w in words]
        total_weight = sum(weights) or float(len(words))

        timings: list[WordTiming] = []
        cursor = 0.0
        for idx, (word, weight) in enumerate(zip(words, weights)):
            if idx == len(words) - 1:
                end = duration_sec
            else:
                end = cursor + duration_sec * (weight / total_weight)
            timings.append(WordTiming(word_id=word.word_id, start_sec=cursor, end_sec=end))
            cursor = end

        return timings

    def synthesize_sentence(
        self,
        book_id: str,
        chapter_id: int,
        sentence: Sentence,
        voice: str = DEFAULT_VOICE,
        speed: float = 1.0,
    ) -> SynthesizedSentence:
        """Synthesize a single sentence (or return from LRU cache)."""
        spoken_text = _prepare_spoken_text(sentence.text)
        key = make_cache_key(book_id, chapter_id, sentence.sentence_id, voice, speed, spoken_text)
        cached = self.get_cached(key)
        if cached is not None:
            return cached

        kokoro = self.load()
        with self._synth_lock:
            # Double-check cache after acquiring synthesis lock.
            cached = self.get_cached(key)
            if cached is not None:
                return cached

            voice_arg: str | np.ndarray = self._custom_voices.get(voice, voice)
            spoken_timings: list = []
            try:
                if not any(ch.isalnum() for ch in spoken_text):
                    raise ValueError("No speakable characters")
                if hasattr(kokoro, "create_timed"):
                    samples, sample_rate, spoken_timings = kokoro.create_timed(
                        spoken_text,
                        voice=voice_arg,
                        speed=float(speed),
                        lang="en-us",
                    )
                else:
                    samples, sample_rate = kokoro.create(
                        spoken_text,
                        voice=voice_arg,
                        speed=float(speed),
                        lang="en-us",
                    )
            except ValueError as exc:
                if "Nothing to synthesize" in str(exc) or "No speakable characters" in str(exc):
                    # Gracefully emit a brief silence for symbol-only lines (e.g. '>>>') instead of crashing.
                    sample_rate = 24000
                    samples = np.zeros(int(sample_rate * 0.2), dtype=np.float32)
                    spoken_timings = []
                else:
                    raise
            samples = np.asarray(samples, dtype=np.float32)
            duration_sec = float(len(samples)) / float(sample_rate) if sample_rate > 0 else 0.0

            buf = io.BytesIO()
            sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
            wav_bytes = buf.getvalue()

            timings = (
                self._align_model_timings(sentence, spoken_timings, duration_sec)
                or self._compute_word_timings(kokoro, sentence, duration_sec)
            )
            result = SynthesizedSentence(
                cache_key=key,
                book_id=book_id,
                chapter_id=chapter_id,
                sentence_id=sentence.sentence_id,
                voice=voice,
                speed=float(speed),
                wav_bytes=wav_bytes,
                duration_sec=duration_sec,
                timings=timings,
            )
            self._put_cache(result)
            return result

    async def synthesize_sentence_async(
        self,
        book_id: str,
        chapter_id: int,
        sentence: Sentence,
        voice: str = DEFAULT_VOICE,
        speed: float = 1.0,
    ) -> SynthesizedSentence:
        """Async wrapper around synthesize_sentence."""
        key = make_cache_key(book_id, chapter_id, sentence.sentence_id, voice, speed, _prepare_spoken_text(sentence.text))
        cached = self.get_cached(key)
        if cached is not None:
            return cached
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            self._executor,
            self.synthesize_sentence,
            book_id,
            chapter_id,
            sentence,
            voice,
            speed,
        )

    def prefetch_sentence(
        self,
        book_id: str,
        chapter_id: int,
        sentence: Sentence,
        voice: str = DEFAULT_VOICE,
        speed: float = 1.0,
    ) -> None:
        """Schedule background synthesis for the next sentence if not already cached."""
        key = make_cache_key(book_id, chapter_id, sentence.sentence_id, voice, speed, _prepare_spoken_text(sentence.text))
        if self.get_cached(key) is not None:
            return
        with self._cache_lock:
            if key in self._in_flight:
                return
            self._in_flight.add(key)

        def _worker() -> None:
            try:
                self.synthesize_sentence(book_id, chapter_id, sentence, voice=voice, speed=speed)
            except Exception as exc:
                logger.warning("Prefetch failed for sentence %s: %s", sentence.sentence_id, exc)
            finally:
                with self._cache_lock:
                    self._in_flight.discard(key)

        self._executor.submit(_worker)
