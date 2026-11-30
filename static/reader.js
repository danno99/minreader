(function() {
  if (window.__kokoroReaderInit) return;
  window.__kokoroReaderInit = true;

  const state = {
    timings: [],
    activeChapterIdx: null,
    activeWordId: null,
    playingChapterIdx: 0,
    rafId: null,
    lastScrollTime: 0,
    scrollCheckTimer: null,
    lastReportedChapter: null,
    requestedChapters: new Set(),
    suppressObserverUntil: 0,
  };

  function getAudio() {
    return document.getElementById('kokoro-audio');
  }

  function setHighlight(chapterIdx, wordId, shouldScroll) {
    if (chapterIdx === state.activeChapterIdx && wordId === state.activeWordId) return;
    if (state.activeChapterIdx !== null && state.activeWordId !== null) {
      const prev = document.getElementById('word-' + state.activeChapterIdx + '-' + state.activeWordId);
      if (prev) prev.classList.remove('active-word');
    }
    state.activeChapterIdx = chapterIdx;
    state.activeWordId = wordId;
    if (chapterIdx !== null && wordId !== null) {
      const el = document.getElementById('word-' + chapterIdx + '-' + wordId);
      if (el) {
        el.classList.add('active-word');
        if (shouldScroll) {
          const rect = el.getBoundingClientRect();
          const vh = window.innerHeight || document.documentElement.clientHeight;
          const topMargin = 110;
          const bottomMargin = 150;
          const now = performance.now();
          if ((rect.top < topMargin || rect.bottom > vh - bottomMargin) && (now - state.lastScrollTime > 250)) {
            state.lastScrollTime = now;
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }
      }
    }
  }

  function findWordAtTime(t) {
    const timings = state.timings;
    if (!timings || !timings.length) return null;
    for (let i = 0; i < timings.length; i++) {
      const item = timings[i];
      if (t >= item.start_sec && t < item.end_sec) {
        return item.word_id;
      }
    }
    if (t >= timings[timings.length - 1].start_sec) {
      return timings[timings.length - 1].word_id;
    }
    return timings[0].word_id;
  }

  function startSyncLoop() {
    if (state.rafId !== null) return;
    function tick() {
      const audio = getAudio();
      if (!audio || audio.paused || audio.ended) {
        state.rafId = null;
        return;
      }
      if (state.timings.length > 0) {
        const wid = findWordAtTime(audio.currentTime);
        if (wid !== null) {
          setHighlight(state.playingChapterIdx, wid, true);
        }
      }
      state.rafId = requestAnimationFrame(tick);
    }
    state.rafId = requestAnimationFrame(tick);
  }

  function stopSyncLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  window.kokoroReader = {
    loadAndPlay(url, timings, startSec, chapterIdx, wordId, autoPlay) {
      const audio = getAudio();
      if (!audio) return;
      state.timings = timings || [];
      state.playingChapterIdx = chapterIdx;
      setHighlight(chapterIdx, wordId, true);

      const startPlayback = () => {
        try {
          audio.currentTime = Math.max(0, startSec || 0);
        } catch (e) {}
        if (autoPlay) {
          audio.play().catch(() => {});
        }
      };

      if (audio.dataset.srcUrl === url && audio.readyState >= 1) {
        startPlayback();
      } else {
        audio.dataset.srcUrl = url;
        audio.src = url;
        audio.load();
        const onMeta = () => {
          audio.removeEventListener('loadedmetadata', onMeta);
          startPlayback();
        };
        audio.addEventListener('loadedmetadata', onMeta);
      }
    },

    seekWithinCurrent(startSec, chapterIdx, wordId, autoPlay) {
      const audio = getAudio();
      if (!audio) return;
      state.playingChapterIdx = chapterIdx;
      setHighlight(chapterIdx, wordId, true);
      try {
        audio.currentTime = Math.max(0, startSec || 0);
      } catch (e) {}
      if (autoPlay && audio.paused) {
        audio.play().catch(() => {});
      }
    },

    play() {
      const audio = getAudio();
      if (audio && audio.src) {
        audio.play().catch(() => {});
      }
    },

    pause() {
      const audio = getAudio();
      if (audio) audio.pause();
    },

    stop() {
      stopSyncLoop();
      const audio = getAudio();
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.dataset.srcUrl = '';
      }
      state.timings = [];
      setHighlight(null, null, false);
    },

    highlightOnly(chapterIdx, wordId) {
      state.playingChapterIdx = chapterIdx;
      setHighlight(chapterIdx, wordId, true);
    },

    getActivePosition() {
      return { chapter_idx: state.activeChapterIdx, word_id: state.activeWordId };
    },

    scrollToChapter(chapterIdx, instant) {
      const el = document.getElementById('chapter-' + chapterIdx);
      if (el) {
        if (instant) {
          state.suppressObserverUntil = performance.now() + 500;
          state.requestedChapters.clear();
        }
        el.scrollIntoView({ block: 'start', behavior: instant ? 'auto' : 'smooth' });
      }
    },

    updateSectionHtml(chapterIdx, innerHtml) {
      const el = document.getElementById('chapter-' + chapterIdx);
      if (el) {
        el.innerHTML = innerHtml;
        el.dataset.parsed = '1';
      }
      state.requestedChapters.delete(chapterIdx);
    },

    checkVisibleUnparsed() {
      if (performance.now() < state.suppressObserverUntil) return;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      const margin = 900;
      const anchorY = vh * 0.30;
      const sections = document.querySelectorAll('.reader-section');
      let activeIdx = null;
      let activeDist = Infinity;
      let bestUnparsedIdx = null;
      let bestUnparsedDist = Infinity;
      const center = vh / 2;

      for (const sec of sections) {
        const rect = sec.getBoundingClientRect();
        const idx = parseInt(sec.dataset.chapter, 10);
        if (Number.isNaN(idx)) continue;

        // Track whichever section covers (or is closest to) the upper third of the viewport.
        if (rect.top <= anchorY && rect.bottom >= anchorY) {
          activeIdx = idx;
          activeDist = 0;
        } else if (activeDist > 0) {
          const d = Math.min(Math.abs(rect.top - anchorY), Math.abs(rect.bottom - anchorY));
          if (d < activeDist) {
            activeDist = d;
            activeIdx = idx;
          }
        }

        // Also check for unparsed placeholders within 900px of the viewport.
        if (sec.dataset.parsed === '0' && rect.bottom >= -margin && rect.top <= vh + margin) {
          if (!state.requestedChapters.has(idx)) {
            const dist = Math.abs((rect.top + rect.bottom) / 2 - center);
            if (dist < bestUnparsedDist) {
              bestUnparsedDist = dist;
              bestUnparsedIdx = idx;
            }
          }
        }
      }

      if (activeIdx !== null && activeIdx !== state.lastReportedChapter && typeof emitEvent === 'function') {
        state.lastReportedChapter = activeIdx;
        emitEvent('chapter-active', { chapter_idx: activeIdx });
      }
      if (bestUnparsedIdx !== null && typeof emitEvent === 'function') {
        state.requestedChapters.add(bestUnparsedIdx);
        emitEvent('chapter-visible', { chapter_idx: bestUnparsedIdx });
      }
    },

    scrollSidebarToActive() {
      const container = document.querySelector('.sidebar-scroll');
      if (!container) return;
      const active = container.querySelector('.active-chapter');
      if (!active) return;
      const cRect = container.getBoundingClientRect();
      const aRect = active.getBoundingClientRect();
      if (aRect.top < cRect.top + 24 || aRect.bottom > cRect.bottom - 24) {
        active.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    },

    initScrollObserver() {
      state.requestedChapters.clear();
      state.lastReportedChapter = null;
    },

    applyTheme(theme) {
      document.documentElement.setAttribute('data-theme', theme);
    },

    applyTypography(fontCss, fontSizePx, maxWidth, lineHeight, textAlign, paraStyle) {
      const root = document.documentElement.style;
      root.setProperty('--reader-font-family', fontCss);
      root.setProperty('--reader-font-size', fontSizePx + 'px');
      if (maxWidth) root.setProperty('--reader-max-width', maxWidth);
      if (lineHeight) root.setProperty('--reader-line-height', String(lineHeight));
      if (textAlign) root.setProperty('--reader-text-align', textAlign);
      const canvas = document.querySelector('.reader-canvas');
      if (canvas) {
        canvas.classList.toggle('para-indented', paraStyle === 'indented');
      }
    },

    async loadLocalFonts(silentOnly) {
      if (typeof window.queryLocalFonts !== 'function') {
        return { supported: false, families: [] };
      }
      if (silentOnly) {
        try {
          if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
            return { supported: true, granted: false, families: [] };
          }
          const perm = await navigator.permissions.query({ name: 'local-fonts' });
          if (perm.state !== 'granted') {
            return { supported: true, granted: false, families: [] };
          }
        } catch (e) {
          return { supported: true, granted: false, families: [] };
        }
      }
      try {
        const fonts = await window.queryLocalFonts();
        const families = Array.from(new Set(fonts.map((f) => f.family).filter(Boolean))).sort();
        return { supported: true, granted: true, families };
      } catch (e) {
        return { supported: true, granted: false, error: String(e), families: [] };
      }
    }
  };

  // Throttled + trailing scroll check: updates active page & unparsed lookahead even during fast scrolling.
  let lastScrollCheck = 0;
  window.addEventListener('scroll', function() {
    const now = performance.now();
    if (now - lastScrollCheck >= 150) {
      lastScrollCheck = now;
      window.kokoroReader.checkVisibleUnparsed();
    }
    if (state.scrollCheckTimer) clearTimeout(state.scrollCheckTimer);
    state.scrollCheckTimer = setTimeout(function() {
      state.scrollCheckTimer = null;
      lastScrollCheck = performance.now();
      window.kokoroReader.checkVisibleUnparsed();
    }, 150);
  }, { passive: true });

  // Delegate clicks on any .reader-word span.
  document.addEventListener('click', function(e) {
    const target = e.target.closest('.reader-word');
    if (!target) return;
    const chIdx = parseInt(target.dataset.chapter, 10);
    const idStr = target.id || '';
    const lastDash = idStr.lastIndexOf('-');
    const wordId = lastDash >= 0 ? parseInt(idStr.slice(lastDash + 1), 10) : NaN;
    if (!Number.isNaN(chIdx) && !Number.isNaN(wordId) && typeof emitEvent === 'function') {
      emitEvent('word-click', { chapter_idx: chIdx, word_id: wordId });
    }
  });

  // Notify Python when a sentence finishes playing.
  document.addEventListener('DOMContentLoaded', attachAudioEvents);
  attachAudioEvents();
  function attachAudioEvents() {
    const audio = getAudio();
    if (!audio || audio.dataset.eventsAttached) return;
    audio.dataset.eventsAttached = '1';
    audio.addEventListener('play', startSyncLoop);
    audio.addEventListener('pause', stopSyncLoop);
    audio.addEventListener('ended', function() {
      stopSyncLoop();
      if (typeof emitEvent === 'function') {
        emitEvent('audio-ended', {});
      }
    });
  }

  // Keyboard shortcuts: Space, ArrowLeft/Right, Shift+ArrowLeft/Right, [ / ].
  document.addEventListener('keydown', function(e) {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (typeof emitEvent === 'function') emitEvent('reader-key', { action: 'toggle' });
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      if (typeof emitEvent === 'function') {
        emitEvent('reader-key', { action: e.shiftKey ? 'next-sentence' : 'next-word' });
      }
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      if (typeof emitEvent === 'function') {
        emitEvent('reader-key', { action: e.shiftKey ? 'prev-sentence' : 'prev-word' });
      }
    } else if (e.key === '[') {
      e.preventDefault();
      if (typeof emitEvent === 'function') emitEvent('reader-key', { action: 'prev-page' });
    } else if (e.key === ']') {
      e.preventDefault();
      if (typeof emitEvent === 'function') emitEvent('reader-key', { action: 'next-page' });
    }
  });
})();
