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
      const prev = document.getElementById('w' + state.activeChapterIdx + '-' + state.activeWordId);
      if (prev) prev.classList.remove('active-word');
    }
    state.activeChapterIdx = chapterIdx;
    state.activeWordId = wordId;
    if (chapterIdx !== null && wordId !== null) {
      const el = document.getElementById('w' + chapterIdx + '-' + wordId);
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
    loadAndPlay(url, timings, startSec, chapterIdx, wordId, autoPlay, playbackRate) {
      const audio = getAudio();
      if (!audio) return;
      state.timings = timings || [];
      state.playingChapterIdx = chapterIdx;
      setHighlight(chapterIdx, wordId, true);

      const rate = Math.max(0.5, Math.min(3.0, Number(playbackRate) || 1.0));
      const startPlayback = () => {
        try {
          audio.preservesPitch = true;
          audio.playbackRate = rate;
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

    setPlaybackRate(playbackRate) {
      const audio = getAudio();
      if (!audio) return;
      const rate = Math.max(0.5, Math.min(3.0, Number(playbackRate) || 1.0));
      try {
        audio.preservesPitch = true;
        audio.playbackRate = rate;
      } catch (e) {}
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
      const sections = document.querySelectorAll('.reader-section');
      const n = sections.length;
      if (!n) return;

      const vh = window.innerHeight || document.documentElement.clientHeight;
      const margin = 900;
      const anchorY = vh * 0.30;
      const center = vh / 2;

      // Binary search for the first section whose bottom >= anchorY (O(log N) layout reads).
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sections[mid].getBoundingClientRect().bottom < anchorY) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }

      const activeSec = sections[lo];
      const activeIdx = parseInt(activeSec.dataset.chapter, 10);

      // Scan only the small local window around `lo` within ±margin of the viewport for unparsed pages.
      let bestUnparsedIdx = null;
      let bestUnparsedDist = Infinity;

      for (let i = lo; i >= 0; i--) {
        const sec = sections[i];
        const rect = sec.getBoundingClientRect();
        if (rect.bottom < -margin) break;
        if (sec.dataset.parsed === '0' && rect.top <= vh + margin) {
          const idx = parseInt(sec.dataset.chapter, 10);
          if (!Number.isNaN(idx) && !state.requestedChapters.has(idx)) {
            const dist = Math.abs((rect.top + rect.bottom) / 2 - center);
            if (dist < bestUnparsedDist) {
              bestUnparsedDist = dist;
              bestUnparsedIdx = idx;
            }
          }
        }
      }
      for (let i = lo + 1; i < n; i++) {
        const sec = sections[i];
        const rect = sec.getBoundingClientRect();
        if (rect.top > vh + margin) break;
        if (sec.dataset.parsed === '0' && rect.bottom >= -margin) {
          const idx = parseInt(sec.dataset.chapter, 10);
          if (!Number.isNaN(idx) && !state.requestedChapters.has(idx)) {
            const dist = Math.abs((rect.top + rect.bottom) / 2 - center);
            if (dist < bestUnparsedDist) {
              bestUnparsedDist = dist;
              bestUnparsedIdx = idx;
            }
          }
        }
      }

      if (!Number.isNaN(activeIdx) && activeIdx !== state.lastReportedChapter && typeof emitEvent === 'function') {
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

    applyTypography(fontCss, fontSizePx, maxWidth, lineHeight, textAlign, paraStyle, twoColumn) {
      const root = document.documentElement.style;
      root.setProperty('--reader-font-family', fontCss);
      root.setProperty('--reader-font-size', fontSizePx + 'px');
      if (maxWidth) root.setProperty('--reader-max-width', maxWidth);
      if (lineHeight) root.setProperty('--reader-line-height', String(lineHeight));
      if (textAlign) root.setProperty('--reader-text-align', textAlign);
      const canvas = document.querySelector('.reader-canvas');
      if (canvas) {
        canvas.classList.toggle('para-indented', paraStyle === 'indented');
        canvas.classList.toggle('two-column', Boolean(twoColumn));
      }
    },

    setFocusMode(enabled) {
      const on = Boolean(enabled);
      document.documentElement.setAttribute('data-focus', on ? '1' : '0');
      document.documentElement.classList.remove('focus-peek');
      if (state.focusPeekTimer) {
        clearTimeout(state.focusPeekTimer);
        state.focusPeekTimer = null;
      }
      return on;
    },

    toggleFocusMode() {
      const currentlyOn = document.documentElement.getAttribute('data-focus') === '1';
      return this.setFocusMode(!currentlyOn);
    },

    focusSearchInput() {
      setTimeout(() => {
        const inp = document.querySelector('.book-search-input input');
        if (inp) {
          inp.focus();
          inp.select();
        }
      }, 80);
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

  // Floating "Explain" pill for text selection lookup.
  let explainBtn = null;
  let pendingLookup = null;

  function hideExplainBtn() {
    if (explainBtn) explainBtn.style.display = 'none';
    pendingLookup = null;
  }

  function ensureExplainBtn() {
    if (explainBtn) return explainBtn;
    explainBtn = document.createElement('button');
    explainBtn.type = 'button';
    explainBtn.className = 'selection-explain-btn';
    explainBtn.textContent = '✦ Explain';
    explainBtn.style.display = 'none';
    explainBtn.addEventListener('mousedown', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
    });
    explainBtn.addEventListener('click', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (pendingLookup && typeof emitEvent === 'function') {
        emitEvent('lookup-request', pendingLookup);
      }
      hideExplainBtn();
      try { window.getSelection().removeAllRanges(); } catch (e) {}
    });
    document.body.appendChild(explainBtn);
    return explainBtn;
  }

  function getBlockContext(node) {
    const el = (node && node.nodeType === 1) ? node : (node ? node.parentElement : null);
    if (!el) return '';
    const block = el.closest('p, li, blockquote, pre, h1, h2, h3, h4');
    return block ? (block.innerText || block.textContent || '').trim() : '';
  }

  document.addEventListener('mouseup', function(e) {
    if (e.detail >= 2) return;
    if (explainBtn && explainBtn.contains(e.target)) return;
    setTimeout(function() {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : '';
      if (!text || sel.rangeCount === 0) {
        hideExplainBtn();
        return;
      }
      const range = sel.getRangeAt(0);
      const anchorEl = range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
      if (!anchorEl || !anchorEl.closest('.reader-canvas')) {
        hideExplainBtn();
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideExplainBtn();
        return;
      }
      pendingLookup = { text: text, context: getBlockContext(anchorEl) };
      const btn = ensureExplainBtn();
      btn.style.display = 'inline-flex';
      const left = Math.max(12, Math.min(window.innerWidth - 110, rect.left + rect.width / 2 - 44));
      const top = Math.max(60, rect.top - 38);
      btn.style.left = left + 'px';
      btn.style.top = top + 'px';
    }, 10);
  });

  let downPos = null;
  let wasDragSelect = false;
  let wordClickTimer = null;

  function cancelPendingWordClick() {
    if (wordClickTimer) {
      clearTimeout(wordClickTimer);
      wordClickTimer = null;
    }
  }

  document.addEventListener('mousedown', function(e) {
    if (explainBtn && !explainBtn.contains(e.target)) {
      hideExplainBtn();
    }
    if (e.detail >= 2) {
      cancelPendingWordClick();
    }
    downPos = { x: e.clientX, y: e.clientY };
    wasDragSelect = false;
  });

  document.addEventListener('mouseup', function(e) {
    if (downPos) {
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      if (dist > 4) {
        wasDragSelect = true;
        cancelPendingWordClick();
      }
      downPos = null;
    }
  }, true);

  window.addEventListener('scroll', hideExplainBtn, { passive: true });

  // Double-click any word -> instant dictionary/explanation lookup without moving cursor.
  document.addEventListener('dblclick', function(e) {
    const target = e.target.closest('.w');
    if (!target || !target.closest('.reader-canvas')) return;
    cancelPendingWordClick();
    hideExplainBtn();
    const sel = window.getSelection ? window.getSelection().toString().trim() : '';
    const word = sel || (target.textContent || '').trim();
    if (word && typeof emitEvent === 'function') {
      emitEvent('lookup-request', { text: word, context: getBlockContext(target) });
    }
  });

  // Delegate clicks on any .w span inside .reader-canvas:
  // - Single click (no drag, no selection, not double-click) -> jump & read
  // - Double-click -> instant word lookup without moving cursor
  // - Drag-select -> select text & show "✦ Explain" without moving cursor
  // - Alt+Click -> instant word lookup without moving cursor
  document.addEventListener('click', function(e) {
    const target = e.target.closest('.w');
    if (!target || !target.closest('.reader-canvas')) return;
    if (e.detail >= 2 || wasDragSelect) {
      cancelPendingWordClick();
      return;
    }
    const selText = window.getSelection ? window.getSelection().toString().trim() : '';
    if (selText) {
      cancelPendingWordClick();
      return;
    }
    if (e.altKey) {
      cancelPendingWordClick();
      e.preventDefault();
      e.stopPropagation();
      const word = (target.textContent || '').trim();
      if (word && typeof emitEvent === 'function') {
        emitEvent('lookup-request', { text: word, context: getBlockContext(target) });
      }
      return;
    }
    const idStr = target.id || '';
    const dash = idStr.indexOf('-');
    const chIdx = (idStr.charAt(0) === 'w' && dash > 1) ? parseInt(idStr.slice(1, dash), 10) : NaN;
    const wordId = dash >= 0 ? parseInt(idStr.slice(dash + 1), 10) : NaN;
    if (!Number.isNaN(chIdx) && !Number.isNaN(wordId) && typeof emitEvent === 'function') {
      cancelPendingWordClick();
      wordClickTimer = setTimeout(function() {
        wordClickTimer = null;
        const activeSel = window.getSelection ? window.getSelection().toString().trim() : '';
        if (activeSel) return;
        emitEvent('word-click', { chapter_idx: chIdx, word_id: wordId });
      }, 300);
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

  // In Focus Mode, briefly reveal header & controls on mouse movement, then hide again.
  let lastFocusPeek = 0;
  window.addEventListener('mousemove', function() {
    if (document.documentElement.getAttribute('data-focus') !== '1') return;
    const now = performance.now();
    if (now - lastFocusPeek < 250 && document.documentElement.classList.contains('focus-peek')) {
      if (state.focusPeekTimer) clearTimeout(state.focusPeekTimer);
      state.focusPeekTimer = setTimeout(function() {
        document.documentElement.classList.remove('focus-peek');
        state.focusPeekTimer = null;
      }, 2200);
      return;
    }
    lastFocusPeek = now;
    document.documentElement.classList.add('focus-peek');
    if (state.focusPeekTimer) clearTimeout(state.focusPeekTimer);
    state.focusPeekTimer = setTimeout(function() {
      document.documentElement.classList.remove('focus-peek');
      state.focusPeekTimer = null;
    }, 2200);
  }, { passive: true });

  // Keyboard shortcuts: Space, ArrowLeft/Right, Shift+ArrowLeft/Right, [ / ], F (focus), / or Ctrl+K (search), Esc.
  document.addEventListener('keydown', function(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (typeof emitEvent === 'function') emitEvent('open-search', {});
      return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) {
      if (e.key === 'Escape' && e.target && typeof e.target.blur === 'function') {
        e.target.blur();
      }
      return;
    }
    if (e.key === 'Escape') {
      hideExplainBtn();
      if (typeof emitEvent === 'function') emitEvent('close-lookup', {});
      if (document.documentElement.getAttribute('data-focus') === '1') {
        e.preventDefault();
        window.kokoroReader.setFocusMode(false);
      }
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      window.kokoroReader.toggleFocusMode();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/') {
      e.preventDefault();
      if (typeof emitEvent === 'function') emitEvent('open-search', {});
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
