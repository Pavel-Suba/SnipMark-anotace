/**
 * SnipMark Embed SDK
 * Vložte do libovolné webové aplikace:
 * <script src="https://VASE-URL/embed.js" data-position="bottom-right" data-label="Výstřižek & Anotace" data-delay="0"></script>
 */
(function () {
  if (window.SnipMark) return;

  var scriptEl = document.currentScript;
  var scriptSrc = scriptEl ? scriptEl.src : '';
  var appOrigin = scriptSrc ? new URL(scriptSrc).origin : window.location.origin;

  var DELAY_OPTIONS = [0, 3, 5, 10];
  var rawDelayAttr = scriptEl ? scriptEl.getAttribute('data-delay') : null;
  var parsedDelay = rawDelayAttr ? parseInt(rawDelayAttr, 10) : 0;
  var initialDelay = !isNaN(parsedDelay) && parsedDelay >= 0 ? parsedDelay : 0;

  var rawLaunchAttr = scriptEl ? scriptEl.getAttribute('data-launch') : null;
  var legacyLiveAttr = scriptEl ? scriptEl.getAttribute('data-live') : null;
  var resolvedLaunchMode =
    rawLaunchAttr === 'live' || rawLaunchAttr === 'editor' || rawLaunchAttr === 'both'
      ? rawLaunchAttr
      : legacyLiveAttr === 'false'
      ? 'editor'
      : 'live';

  var globalCfg =
    window.SnipMarkConfig && typeof window.SnipMarkConfig === 'object' ? window.SnipMarkConfig : null;

  var config = {
    position: (scriptEl && scriptEl.getAttribute('data-position')) || 'bottom-right',
    launchMode: resolvedLaunchMode,
    autoOpen: (scriptEl && scriptEl.getAttribute('data-auto-open')) || '',
    bookmarklet: scriptEl ? scriptEl.getAttribute('data-bookmarklet') === 'true' : false,
    label: (scriptEl && scriptEl.getAttribute('data-label')) || 'Výstřižek',
    liveLabel: (scriptEl && scriptEl.getAttribute('data-live-label')) || 'Živá vrstva',
    liveButton: resolvedLaunchMode === 'live' || resolvedLaunchMode === 'both',
    size: (scriptEl && scriptEl.getAttribute('data-size')) || 'large',
    shortcut: (scriptEl && scriptEl.getAttribute('data-shortcut')) || 'Alt+S',
    accent: (scriptEl && scriptEl.getAttribute('data-accent')) || '#2563EB',
    captureMode: (scriptEl && scriptEl.getAttribute('data-capture')) || 'screen',
    delay: initialDelay,
    saveEnabled:
      (scriptEl ? scriptEl.getAttribute('data-save') === 'true' : false) ||
      Boolean(globalCfg && globalCfg.save === true),
    saveLabel:
      (scriptEl && scriptEl.getAttribute('data-save-label')) ||
      (globalCfg && typeof globalCfg.saveLabel === 'string' && globalCfg.saveLabel) ||
      'Uložit do aplikace',
    onSave: globalCfg && typeof globalCfg.onSave === 'function' ? globalCfg.onSave : null,
  };

  if (config.bookmarklet && scriptEl && !scriptEl.getAttribute('data-position')) {
    config.position = 'custom';
  }

  var currentDelay = config.delay;
  var overlayIframe = null;
  var widgetWrap = null;
  var floatingBtn = null;
  var liveBtn = null;
  var delayBtn = null;
  var delayMenu = null;
  var isDelayMenuOpen = false;
  var activeCancelFn = null;
  var pendingDataUrl = null;
  var pendingShapes = null;
  var modernScreenshotPromise = null;
  var liveState = null;
  var pendingSaveRequests = {};

  var SCISSORS_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="6" cy="6" r="3"></circle>' +
    '<path d="M8.12 8.12 12 12"></path>' +
    '<path d="M20 4 8.12 15.88"></path>' +
    '<circle cx="6" cy="18" r="3"></circle>' +
    '<path d="M14.8 14.8 20 20"></path>' +
    '</svg>';

  var LAYERS_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>' +
    '<polyline points="2 17 12 22 22 17"></polyline>' +
    '<polyline points="2 12 12 17 22 12"></polyline>' +
    '</svg>';

  var CLOCK_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"></circle>' +
    '<polyline points="12 6 12 12 16 14"></polyline>' +
    '</svg>';

  var TOOL_ICONS = {
    select:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/></svg>',
    crop:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
    arrow:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>',
    blur:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>',
    rect:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/></svg>',
    highlighter:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>',
    pen:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    textbox:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16"/><path d="M12 6v13"/><path d="M8.5 19h7"/></svg>',
    pin:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
    eraser:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>',
  };

  var GRIP_SVG =
    '<svg width="14" height="16" viewBox="0 0 14 16" fill="currentColor" aria-hidden="true">' +
    '<circle cx="4" cy="3" r="1.3"></circle><circle cx="10" cy="3" r="1.3"></circle>' +
    '<circle cx="4" cy="8" r="1.3"></circle><circle cx="10" cy="8" r="1.3"></circle>' +
    '<circle cx="4" cy="13" r="1.3"></circle><circle cx="10" cy="13" r="1.3"></circle>' +
    '</svg>';

  var LIVE_TOOLS = [
    { id: 'select', label: 'Výběr / přesun' },
    { id: 'crop', label: 'Výřez oblasti' },
    { id: 'arrow', label: 'Šipka' },
    { id: 'blur', label: 'Rozmazání' },
    { id: 'rect', label: 'Obdélník' },
    { id: 'highlighter', label: 'Zvýrazňovač' },
    { id: 'pen', label: 'Pero' },
    { id: 'textbox', label: 'Text (T)' },
    { id: 'pin', label: 'Číslovaný bod' },
    { id: 'eraser', label: 'Guma' },
  ];

  var LIVE_COLORS = ['#ef4444', '#f97316', '#eab308', '#16a34a', '#2563eb', '#0f172a'];
  var LIVE_BLUR_STEPS = [4, 6, 10, 16];
  var LIVE_SHAPE_KINDS = [
    {
      id: 'rect',
      label: 'Obdélník',
      svg: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1"/></svg>',
    },
    {
      id: 'ellipse',
      label: 'Elipsa',
      svg: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><ellipse cx="8" cy="8" rx="5.8" ry="4.6"/></svg>',
    },
    {
      id: 'line',
      label: 'Čára',
      svg: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><line x1="2.5" y1="12.5" x2="13.5" y2="3.5"/></svg>',
    },
    {
      id: 'triangle',
      label: 'Trojúhelník',
      svg: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><polygon points="8,2.4 13.8,13 2.2,13"/></svg>',
    },
    {
      id: 'star',
      label: 'Hvězda',
      svg: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><polygon points="8,1.8 9.9,5.6 14.1,6.2 11,9.1 11.8,13.3 8,11.3 4.2,13.3 5,9.1 1.9,6.2 6.1,5.6"/></svg>',
    },
  ];

  function createCancelError() {
    var err = new Error('SnipMark countdown cancelled');
    err.name = 'SnipMarkCancelled';
    return err;
  }

  function loadModernScreenshot() {
    if (window.modernScreenshot && window.modernScreenshot.domToPng) {
      return Promise.resolve(window.modernScreenshot);
    }
    if (!modernScreenshotPromise) {
      modernScreenshotPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'https://unpkg.com/modern-screenshot@4.6.0/dist/index.js';
        s.onload = function () {
          resolve(window.modernScreenshot);
        };
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    return modernScreenshotPromise;
  }

  function getHiDpiScale() {
    return Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
  }

  function getContrastTextColor(hex) {
    if (!hex || typeof hex !== 'string') return '#ffffff';
    var clean = hex.replace('#', '');
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    if (clean.length !== 6) return '#ffffff';
    var r = parseInt(clean.slice(0, 2), 16);
    var g = parseInt(clean.slice(2, 4), 16);
    var b = parseInt(clean.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return '#ffffff';
    var luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.65 ? '#0f172a' : '#ffffff';
  }

  function setWidgetVisible(visible) {
    var val = visible ? 'visible' : 'hidden';
    if (widgetWrap) {
      widgetWrap.style.visibility = val;
    } else if (floatingBtn) {
      floatingBtn.style.visibility = val;
    }
  }

  function waitTwoFrames() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () {
        requestAnimationFrame(resolve);
      });
    });
  }

  function cloneShapes(list) {
    try {
      return JSON.parse(JSON.stringify(list));
    } catch (e) {
      return [];
    }
  }

  function closeDelayMenu() {
    isDelayMenuOpen = false;
    if (delayMenu) {
      delayMenu.style.display = 'none';
    }
    if (delayBtn) {
      delayBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function updateDelayMenuSelection() {
    if (!delayMenu) return;
    var items = delayMenu.querySelectorAll('button[data-delay-value]');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var val = parseInt(item.getAttribute('data-delay-value'), 10);
      var active = val === currentDelay;
      item.style.background = active ? '#eff6ff' : 'transparent';
      item.style.color = active ? '#1d4ed8' : '#334155';
      item.style.fontWeight = active ? '600' : '500';
      item.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  function updateDelayButtonLabel() {
    if (!delayBtn) return;
    delayBtn.title =
      currentDelay > 0
        ? 'Zpoždění snímku: ' + currentDelay + ' s (kliknutím změníte)'
        : 'Zpoždění snímku: okamžitě (kliknutím nastavíte)';
    delayBtn.setAttribute('aria-label', delayBtn.title);
    delayBtn.innerHTML =
      CLOCK_SVG +
      (currentDelay > 0
        ? '<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;">' +
          currentDelay +
          's</span>'
        : '');
    delayBtn.style.color = currentDelay > 0 ? '#0f172a' : '#475569';
    delayBtn.style.borderColor = currentDelay > 0 ? '#94a3b8' : 'rgba(15,23,42,0.14)';
    updateDelayMenuSelection();
  }

  function renderTriggerButtonState(remainingSeconds) {
    if (!floatingBtn) return;
    var isCompact = config.size === 'compact';

    if (typeof remainingSeconds === 'number' && remainingSeconds > 0) {
      closeDelayMenu();
      floatingBtn.style.background = '#d97706';
      floatingBtn.style.color = '#ffffff';
      floatingBtn.style.border = '1px solid rgba(255,255,255,0.28)';
      floatingBtn.title = 'Fotím za ' + remainingSeconds + ' s — kliknutím zrušíte (Esc)';
      floatingBtn.setAttribute('aria-label', floatingBtn.title);
      if (isCompact) {
        floatingBtn.innerHTML =
          '<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:14px;font-weight:700;">' +
          remainingSeconds +
          '</span>';
      } else {
        floatingBtn.innerHTML =
          '<span style="display:inline-flex;align-items:center;gap:6px;">' +
          '<span style="width:7px;height:7px;border-radius:9999px;background:#ffffff;display:inline-block;"></span>' +
          '<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;">' +
          remainingSeconds +
          ' s · Zrušit</span>' +
          '</span>';
      }
      if (delayBtn) {
        delayBtn.disabled = true;
        delayBtn.style.opacity = '0.5';
        delayBtn.style.cursor = 'not-allowed';
      }
      if (liveBtn) {
        liveBtn.disabled = true;
        liveBtn.style.opacity = '0.5';
        liveBtn.style.cursor = 'not-allowed';
      }
      return;
    }

    var textColor = getContrastTextColor(config.accent);
    floatingBtn.style.background = config.accent;
    floatingBtn.style.color = textColor;
    floatingBtn.style.border =
      textColor === '#0f172a'
        ? '1px solid rgba(15,23,42,0.16)'
        : '1px solid rgba(255,255,255,0.18)';
    if (isCompact) {
      floatingBtn.setAttribute('aria-label', config.label);
      floatingBtn.title = config.label;
      floatingBtn.innerHTML = SCISSORS_SVG;
    } else {
      floatingBtn.textContent = config.label;
      floatingBtn.title =
        currentDelay > 0 ? config.label + ' (zpoždění ' + currentDelay + ' s)' : config.label;
      floatingBtn.removeAttribute('aria-label');
    }
    if (delayBtn) {
      delayBtn.disabled = false;
      delayBtn.style.opacity = '1';
      delayBtn.style.cursor = 'pointer';
    }
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.style.opacity = '1';
      liveBtn.style.cursor = 'pointer';
    }
  }

  function runCountdown(seconds, onAbortExternal) {
    var total = Math.max(0, Math.round(seconds || 0));
    if (total <= 0) {
      return Promise.resolve();
    }

    return new Promise(function (resolve, reject) {
      var remaining = total;
      var settled = false;
      var timerId = null;

      var finishCancel = function () {
        if (settled) return;
        settled = true;
        if (timerId !== null) clearInterval(timerId);
        if (activeCancelFn === finishCancel) activeCancelFn = null;
        renderTriggerButtonState(null);
        if (typeof onAbortExternal === 'function') {
          try {
            onAbortExternal();
          } catch (e) {}
        }
        reject(createCancelError());
      };

      activeCancelFn = finishCancel;
      renderTriggerButtonState(remaining);

      timerId = setInterval(function () {
        remaining -= 1;
        if (remaining <= 0) {
          if (settled) return;
          settled = true;
          clearInterval(timerId);
          if (activeCancelFn === finishCancel) activeCancelFn = null;
          renderTriggerButtonState(null);
          resolve();
        } else {
          renderTriggerButtonState(remaining);
        }
      }, 1000);
    });
  }

  function captureViaDisplayMedia(delaySeconds) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return Promise.reject(new Error('getDisplayMedia_unsupported'));
    }

    var scale = getHiDpiScale();
    var idealW = Math.round((window.innerWidth || 1920) * scale);
    var idealH = Math.round((window.innerHeight || 1080) * scale);
    var maxDim = 3840;
    if (idealW > maxDim || idealH > maxDim) {
      var ratio = Math.min(maxDim / idealW, maxDim / idealH);
      idealW = Math.round(idealW * ratio);
      idealH = Math.round(idealH * ratio);
    }

    return navigator.mediaDevices
      .getDisplayMedia({
        video: {
          cursor: 'never',
          width: { ideal: idealW },
          height: { ideal: idealH },
          frameRate: { ideal: 30 },
        },
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      })
      .then(function (stream) {
        var videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && 'contentHint' in videoTrack) {
          try {
            videoTrack.contentHint = 'text';
          } catch (e) {}
        }

        return new Promise(function (resolve, reject) {
          var video = document.createElement('video');
          video.srcObject = stream;
          video.muted = true;
          video.playsInline = true;
          var cleaned = false;

          var cleanup = function () {
            if (cleaned) return;
            cleaned = true;
            if (videoTrack) {
              videoTrack.removeEventListener('ended', handleTrackEnded);
            }
            stream.getTracks().forEach(function (t) {
              t.stop();
            });
            video.srcObject = null;
            renderTriggerButtonState(null);
            setWidgetVisible(true);
          };

          var handleTrackEnded = function () {
            if (activeCancelFn) {
              activeCancelFn();
            } else {
              cleanup();
              reject(createCancelError());
            }
          };

          if (videoTrack) {
            videoTrack.addEventListener('ended', handleTrackEnded, { once: true });
          }

          video.onloadedmetadata = function () {
            video
              .play()
              .then(function () {
                var waitPromise =
                  delaySeconds > 0
                    ? runCountdown(delaySeconds, cleanup)
                    : new Promise(function (r) {
                        setTimeout(r, 120);
                      });

                return waitPromise.then(function () {
                  setWidgetVisible(false);
                  return waitTwoFrames().then(function () {
                    var canvas = document.createElement('canvas');
                    canvas.width = video.videoWidth || idealW;
                    canvas.height = video.videoHeight || idealH;
                    var ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.imageSmoothingEnabled = true;
                      ctx.imageSmoothingQuality = 'high';
                      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    }
                    var dataUrl = canvas.toDataURL('image/png');
                    canvas.width = 0;
                    canvas.height = 0;
                    cleanup();
                    resolve(dataUrl);
                  });
                });
              })
              .catch(function (err) {
                cleanup();
                reject(err);
              });
          };
          video.onerror = function (err) {
            cleanup();
            reject(err);
          };
        });
      });
  }

  function captureViaDom(delaySeconds) {
    var waitPromise = delaySeconds > 0 ? runCountdown(delaySeconds) : Promise.resolve();
    return waitPromise.then(function () {
      setWidgetVisible(false);
      if (liveState && liveState.root) {
        liveState.root.style.visibility = 'hidden';
      }
      return waitTwoFrames()
        .then(function () {
          return loadModernScreenshot();
        })
        .then(function (ms) {
          return ms.domToPng(document.documentElement, {
            width: window.innerWidth,
            height: window.innerHeight,
            scale: getHiDpiScale(),
            backgroundColor: '#ffffff',
            style: {
              transform: 'translate(' + -window.scrollX + 'px, ' + -window.scrollY + 'px)',
              transformOrigin: 'top left',
            },
            filter: function (node) {
              if (node && node.getAttribute && node.getAttribute('data-snipmark-ignore') === 'true') {
                return false;
              }
              return true;
            },
          });
        })
        .finally(function () {
          if (liveState && liveState.root) {
            liveState.root.style.visibility = 'visible';
          }
          setWidgetVisible(true);
        });
    });
  }

  function captureViewport(overrideDelay) {
    var delaySeconds =
      typeof overrideDelay === 'number' && !isNaN(overrideDelay) && overrideDelay >= 0
        ? Math.round(overrideDelay)
        : currentDelay;

    closeDelayMenu();

    var capturePromise =
      config.captureMode === 'dom'
        ? captureViaDom(delaySeconds).catch(function (err) {
            if (err && err.name === 'SnipMarkCancelled') return null;
            throw err;
          })
        : captureViaDisplayMedia(delaySeconds).catch(function (err) {
            var name = err && err.name ? err.name : '';
            var msg = err && err.message ? err.message : '';
            if (name === 'SnipMarkCancelled') {
              return null;
            }
            var isPolicyBlocked = /permissions policy|feature policy|disallowed/i.test(msg);
            if ((name === 'NotAllowedError' || name === 'AbortError') && !isPolicyBlocked) {
              return null;
            }
            return captureViaDom(delaySeconds).catch(function (domErr) {
              if (domErr && domErr.name === 'SnipMarkCancelled') return null;
              throw domErr;
            });
          });

    return capturePromise.finally(function () {
      renderTriggerButtonState(null);
      setWidgetVisible(true);
    });
  }

  function closeOverlay() {
    if (overlayIframe && overlayIframe.parentNode) {
      overlayIframe.parentNode.removeChild(overlayIframe);
    }
    overlayIframe = null;
    pendingDataUrl = null;
    pendingShapes = null;
    document.body.style.overflow = '';
  }

  function handleHostSaveResult(detail) {
    if (!detail || typeof detail !== 'object') return;
    var reqId = detail.requestId;
    if (!reqId || !pendingSaveRequests[reqId]) return;
    var entry = pendingSaveRequests[reqId];
    delete pendingSaveRequests[reqId];
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve({
      requestId: reqId,
      ok: Boolean(detail.ok),
      error: typeof detail.error === 'string' && detail.error ? detail.error : undefined,
    });
  }

  window.addEventListener('snipmark:save-result', function (event) {
    handleHostSaveResult(event && event.detail);
  });

  function dispatchHostSave(payload) {
    var reqId =
      (payload && typeof payload.requestId === 'string' && payload.requestId) ||
      'snip_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

    var fullPayload = {
      requestId: reqId,
      imageDataUrl: payload.imageDataUrl,
      mimeType: payload.mimeType || 'image/png',
      width: payload.width || 0,
      height: payload.height || 0,
      pageUrl: window.location.href,
      pageTitle: document.title || '',
      note: typeof payload.note === 'string' ? payload.note.trim() : '',
      capturedAt: payload.capturedAt || new Date().toISOString(),
    };

    return new Promise(function (resolve) {
      var timer = setTimeout(function () {
        if (pendingSaveRequests[reqId]) {
          delete pendingSaveRequests[reqId];
          resolve({
            requestId: reqId,
            ok: false,
            error: 'Hostitelská aplikace neodpověděla včas (snipmark:save-result).',
          });
        }
      }, 20000);

      pendingSaveRequests[reqId] = { resolve: resolve, timer: timer };

      try {
        window.dispatchEvent(new CustomEvent('snipmark:save', { detail: fullPayload }));
      } catch (e) {}

      try {
        window.postMessage(
          {
            type: 'snipmark:save',
            requestId: fullPayload.requestId,
            imageDataUrl: fullPayload.imageDataUrl,
            mimeType: fullPayload.mimeType,
            width: fullPayload.width,
            height: fullPayload.height,
            pageUrl: fullPayload.pageUrl,
            pageTitle: fullPayload.pageTitle,
            note: fullPayload.note,
            capturedAt: fullPayload.capturedAt,
          },
          '*'
        );
      } catch (e) {}

      if (typeof config.onSave === 'function') {
        try {
          Promise.resolve(config.onSave(fullPayload))
            .then(function (res) {
              if (!pendingSaveRequests[reqId]) return;
              if (res && typeof res === 'object' && 'ok' in res) {
                handleHostSaveResult({
                  requestId: reqId,
                  ok: Boolean(res.ok),
                  error: typeof res.error === 'string' ? res.error : undefined,
                });
              } else if (typeof res === 'boolean') {
                handleHostSaveResult({ requestId: reqId, ok: res });
              }
            })
            .catch(function (err) {
              handleHostSaveResult({
                requestId: reqId,
                ok: false,
                error: err && err.message ? err.message : 'Uložení do aplikace selhalo.',
              });
            });
        } catch (err) {
          handleHostSaveResult({
            requestId: reqId,
            ok: false,
            error: err && err.message ? err.message : 'Uložení do aplikace selhalo.',
          });
        }
      }
    });
  }

  function openOverlay(dataUrl, shapes) {
    closeOverlay();
    pendingDataUrl = dataUrl;
    pendingShapes = Array.isArray(shapes) ? shapes : null;

    var iframe = document.createElement('iframe');
    iframe.src = appOrigin + '/?mode=embed';
    iframe.setAttribute('data-snipmark-ignore', 'true');
    iframe.setAttribute('allow', 'clipboard-write; display-capture');
    iframe.style.position = 'fixed';
    iframe.style.inset = '0';
    iframe.style.width = '100vw';
    iframe.style.height = '100vh';
    iframe.style.border = 'none';
    iframe.style.zIndex = '2147483647';
    iframe.style.background = 'rgba(15, 23, 42, 0.72)';

    document.body.style.overflow = 'hidden';
    document.body.appendChild(iframe);
    overlayIframe = iframe;
  }

  /* =========================================================================
   * ŽIVÁ ANOTAČNÍ VRSTVA PŘÍMO NAD STRÁNKOU APLIKACE (BEZ PROHLÍŽEČOVÉHO OKNA)
   * ========================================================================= */

  function distPointToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1;
    var dy = y2 - y1;
    var lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    var t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function getPinRadius(s) {
    return Math.max(11, (s.radius || 23) * (s.scale || 1));
  }

  function getRectLineEndpoints(s) {
    var scale = s.scale || 1;
    var x1 = s.x || 0;
    var y1 = s.y || 0;
    var x2 =
      typeof s.arrowEndX === 'number'
        ? s.arrowEndX
        : x1 + (typeof s.width === 'number' ? s.width * scale : 0);
    var y2 =
      typeof s.arrowEndY === 'number'
        ? s.arrowEndY
        : y1 + (typeof s.height === 'number' ? s.height * scale : 0);
    return { x1: x1, y1: y1, x2: x2, y2: y2 };
  }

  function convertRectShapeKind(s, nextKind) {
    var copy = cloneShapes([s])[0];
    var prevKind = copy.shapeKind || 'rect';
    if (prevKind === nextKind) return copy;

    if (nextKind === 'line') {
      var box = getShapeBox(copy);
      copy.shapeKind = 'line';
      copy.x = box.x;
      copy.y = box.y + box.height / 2;
      copy.arrowEndX = box.x + Math.max(40, box.width);
      copy.arrowEndY = box.y + box.height / 2;
      copy.width = Math.max(40, box.width);
      copy.height = 0;
      return copy;
    }

    if (prevKind === 'line') {
      var pts = getRectLineEndpoints(copy);
      var minX = Math.min(pts.x1, pts.x2);
      var minY = Math.min(pts.y1, pts.y2);
      copy.shapeKind = nextKind;
      copy.x = minX;
      copy.y = minY;
      copy.width = Math.max(44, Math.abs(pts.x2 - pts.x1));
      copy.height = Math.max(44, Math.abs(pts.y2 - pts.y1));
      delete copy.arrowEndX;
      delete copy.arrowEndY;
      return copy;
    }

    copy.shapeKind = nextKind;
    return copy;
  }

  function buildBasicShapePath(ctx, kind, x, y, w, h) {
    ctx.beginPath();
    if (kind === 'ellipse') {
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      ctx.closePath();
      return;
    }
    if (kind === 'triangle') {
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      return;
    }
    if (kind === 'star') {
      var cx = x + w / 2;
      var cy = y + h / 2;
      var outerRx = Math.max(2, w / 2);
      var outerRy = Math.max(2, h / 2);
      var innerRx = outerRx * 0.4;
      var innerRy = outerRy * 0.4;
      for (var i = 0; i < 10; i++) {
        var ang = -Math.PI / 2 + (i * Math.PI) / 5;
        var rx = i % 2 === 0 ? outerRx : innerRx;
        var ry = i % 2 === 0 ? outerRy : innerRy;
        var px = cx + Math.cos(ang) * rx;
        var py = cy + Math.sin(ang) * ry;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      return;
    }
    ctx.rect(x, y, w, h);
  }

  function drawLineArrowHead(ctx, tipX, tipY, fromX, fromY, color, strokeWidth) {
    var angle = Math.atan2(tipY - fromY, tipX - fromX);
    var headLen = Math.max(11, strokeWidth * 3.6);
    var spread = Math.PI / 6.2;

    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - headLen * Math.cos(angle - spread),
      tipY - headLen * Math.sin(angle - spread)
    );
    ctx.lineTo(
      tipX - headLen * Math.cos(angle + spread),
      tipY - headLen * Math.sin(angle + spread)
    );
    ctx.closePath();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, strokeWidth * 0.65);
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }

  function getTextBoxText(s) {
    if (s.blocks && s.blocks.length) {
      var parts = [];
      for (var i = 0; i < s.blocks.length; i++) {
        if (s.blocks[i].kind === 'text' && s.blocks[i].text) {
          parts.push(s.blocks[i].text);
        }
      }
      if (parts.length) return parts.join('\n');
    }
    return s.text || '';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function drawPointerRay(ctx, startX, startY, endX, endY, color, scaleFactor) {
    var sc = scaleFactor || 1;
    var angle = Math.atan2(endY - startY, endX - startX);
    var headLen = 13 * sc;
    var shaftEndX = endX - Math.cos(angle) * (headLen * 0.6);
    var shaftEndY = endY - Math.sin(angle) * (headLen * 0.6);

    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6 * sc;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * sc;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(
      endX - headLen * Math.cos(angle - Math.PI / 6.5),
      endY - headLen * Math.sin(angle - Math.PI / 6.5)
    );
    ctx.lineTo(
      endX - headLen * Math.cos(angle + Math.PI / 6.5),
      endY - headLen * Math.sin(angle + Math.PI / 6.5)
    );
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5 * sc;
    ctx.stroke();
  }

  function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxHeight, tolerance) {
    var tol = typeof tolerance === 'number' ? tolerance : 4;
    var paragraphs = String(text || '').split('\n');
    var cursorY = y;
    for (var p = 0; p < paragraphs.length; p++) {
      var words = paragraphs[p].split(' ');
      var line = '';
      for (var i = 0; i < words.length; i++) {
        var testLine = line ? line + ' ' + words[i] : words[i];
        if (ctx.measureText(testLine).width > maxWidth && line) {
          if (cursorY > y && cursorY + lineHeight > y + maxHeight + tol) return cursorY;
          ctx.fillText(line, x, cursorY);
          line = words[i];
          cursorY += lineHeight;
        } else {
          line = testLine;
        }
      }
      if (cursorY > y && cursorY + lineHeight > y + maxHeight + tol) return cursorY;
      ctx.fillText(line, x, cursorY);
      cursorY += lineHeight;
    }
    return cursorY;
  }

  function getShapeBox(s) {
    var scale = s.scale || 1;
    if (s.type === 'arrow' || (s.type === 'rect' && s.shapeKind === 'line')) {
      var ptsLine =
        s.type === 'rect'
          ? getRectLineEndpoints(s)
          : {
              x1: s.x || 0,
              y1: s.y || 0,
              x2: typeof s.arrowEndX === 'number' ? s.arrowEndX : s.x || 0,
              y2: typeof s.arrowEndY === 'number' ? s.arrowEndY : s.y || 0,
            };
      var minX = Math.min(ptsLine.x1, ptsLine.x2);
      var minY = Math.min(ptsLine.y1, ptsLine.y2);
      return {
        x: minX,
        y: minY,
        width: Math.max(12, Math.abs(ptsLine.x2 - ptsLine.x1)),
        height: Math.max(12, Math.abs(ptsLine.y2 - ptsLine.y1)),
      };
    }
    if (s.type === 'pin') {
      var r = getPinRadius(s);
      return {
        x: (s.x || 0) - r,
        y: (s.y || 0) - r,
        width: r * 2,
        height: r * 2,
      };
    }
    if (s.type === 'pen' || s.type === 'highlighter') {
      var pts = s.points || [];
      if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 };
      var lx = pts[0].x,
        rx = pts[0].x,
        ty = pts[0].y,
        by = pts[0].y;
      for (var i = 1; i < pts.length; i++) {
        if (pts[i].x < lx) lx = pts[i].x;
        if (pts[i].x > rx) rx = pts[i].x;
        if (pts[i].y < ty) ty = pts[i].y;
        if (pts[i].y > by) by = pts[i].y;
      }
      return { x: lx, y: ty, width: Math.max(12, rx - lx), height: Math.max(12, by - ty) };
    }
    var rawX = s.x || 0;
    var rawY = s.y || 0;
    var rawW = (s.width || 0) * scale;
    var rawH = (s.height || 0) * scale;
    return {
      x: rawW >= 0 ? rawX : rawX + rawW,
      y: rawH >= 0 ? rawY : rawY + rawH,
      width: Math.max(12, Math.abs(rawW)),
      height: Math.max(12, Math.abs(rawH)),
    };
  }

  function findLiveShapeAtPoint(shapes, x, y) {
    for (var i = shapes.length - 1; i >= 0; i--) {
      var s = shapes[i];
      if (s.type === 'arrow') {
        var d = distPointToSegment(
          x,
          y,
          s.x || 0,
          s.y || 0,
          typeof s.arrowEndX === 'number' ? s.arrowEndX : s.x || 0,
          typeof s.arrowEndY === 'number' ? s.arrowEndY : s.y || 0
        );
        if (d <= Math.max(12, (s.strokeWidth || 4) * 2)) return s;
      } else if (s.type === 'pin') {
        var r = getPinRadius(s) + 6;
        if (Math.hypot(x - (s.x || 0), y - (s.y || 0)) <= r) return s;
        if (typeof s.arrowEndX === 'number' && typeof s.arrowEndY === 'number') {
          if (distPointToSegment(x, y, s.x || 0, s.y || 0, s.arrowEndX, s.arrowEndY) <= 10) return s;
        }
      } else if (s.type === 'pen' || s.type === 'highlighter') {
        var pts = s.points || [];
        var tol = s.type === 'highlighter' ? 14 : 10;
        for (var j = 0; j < pts.length; j++) {
          var p1 = pts[j];
          var p2 = pts[Math.min(pts.length - 1, j + 1)];
          if (distPointToSegment(x, y, p1.x, p1.y, p2.x, p2.y) <= tol) return s;
        }
      } else {
        var box = getShapeBox(s);
        if (s.type === 'rect') {
          if (s.shapeKind === 'line') {
            var lPts = getRectLineEndpoints(s);
            var ld = distPointToSegment(x, y, lPts.x1, lPts.y1, lPts.x2, lPts.y2);
            if (ld <= Math.max(12, (s.strokeWidth || 3) * 2)) return s;
            continue;
          }
          var inOuter =
            x >= box.x - 8 &&
            x <= box.x + box.width + 8 &&
            y >= box.y - 8 &&
            y <= box.y + box.height + 8;
          if (s.fillColor) {
            if (inOuter) return s;
          } else {
            var inInner =
              box.width > 24 &&
              box.height > 24 &&
              x >= box.x + 8 &&
              x <= box.x + box.width - 8 &&
              y >= box.y + 8 &&
              y <= box.y + box.height - 8;
            if (inOuter && !inInner) return s;
          }
        } else {
          if (x >= box.x - 6 && x <= box.x + box.width + 6 && y >= box.y - 6 && y <= box.y + box.height + 6) {
            return s;
          }
          if (s.type === 'textbox' && typeof s.arrowEndX === 'number' && typeof s.arrowEndY === 'number') {
            var cx = box.x + box.width / 2;
            var cy = box.y + box.height / 2;
            if (distPointToSegment(x, y, cx, cy, s.arrowEndX, s.arrowEndY) <= 10) return s;
          }
        }
      }
    }
    return null;
  }

  function drawLiveShapesOnContext(
    ctx,
    shapes,
    selectedId,
    isLiveOverlay,
    cleanSourceCanvas,
    scaleForBlur,
    editingTextId
  ) {
    var blurScale = scaleForBlur || 1;
    for (var i = 0; i < shapes.length; i++) {
      var shape = shapes[i];
      var scale = shape.scale || 1;
      ctx.save();

      if (shape.type === 'pen' || shape.type === 'highlighter') {
        var pts = shape.points || [];
        if (pts.length > 0) {
          ctx.beginPath();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = Math.max(1, (shape.strokeWidth || 4) * scale);
          if (shape.type === 'highlighter') {
            ctx.globalAlpha = 0.36;
            ctx.globalCompositeOperation = 'multiply';
          }
          ctx.moveTo(pts[0].x, pts[0].y);
          if (pts.length === 1) {
            ctx.lineTo(pts[0].x + 0.5, pts[0].y + 0.5);
          } else {
            for (var p = 1; p < pts.length; p++) {
              var prev = pts[p - 1];
              var curr = pts[p];
              ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) / 2, (prev.y + curr.y) / 2);
            }
            ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
          }
          ctx.stroke();
        }
      } else if (shape.type === 'blur') {
        var bBox = getShapeBox(shape);
        if (bBox.width >= 2 && bBox.height >= 2) {
          if (isLiveOverlay) {
            ctx.strokeStyle =
              selectedId === shape.id ? 'rgba(15, 23, 42, 0.85)' : 'rgba(100, 116, 139, 0.55)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            ctx.strokeRect(bBox.x, bBox.y, bBox.width, bBox.height);
            ctx.setLineDash([]);
          } else if (cleanSourceCanvas) {
            var blurMode = shape.blurMode || 'gaussian';
            var radiusVal = shape.blurRadius || 6;
            if (blurMode === 'pixelate') {
              var blockSize = Math.max(4, Math.round(radiusVal * 0.9 * blurScale));
              var tinyW = Math.max(1, Math.round(bBox.width / blockSize));
              var tinyH = Math.max(1, Math.round(bBox.height / blockSize));
              var tiny = document.createElement('canvas');
              tiny.width = tinyW;
              tiny.height = tinyH;
              var tCtx = tiny.getContext('2d');
              if (tCtx) {
                tCtx.imageSmoothingEnabled = false;
                tCtx.drawImage(
                  cleanSourceCanvas,
                  bBox.x,
                  bBox.y,
                  bBox.width,
                  bBox.height,
                  0,
                  0,
                  tinyW,
                  tinyH
                );
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(tiny, 0, 0, tinyW, tinyH, bBox.x, bBox.y, bBox.width, bBox.height);
              }
              tiny.width = 0;
              tiny.height = 0;
            } else {
              ctx.beginPath();
              ctx.rect(bBox.x, bBox.y, bBox.width, bBox.height);
              ctx.clip();
              var radiusPx = Math.max(4, Math.round(radiusVal * blurScale));
              ctx.filter = 'blur(' + radiusPx + 'px)';
              ctx.drawImage(cleanSourceCanvas, 0, 0);
              ctx.filter = 'none';
            }
          }
        }
      } else if (shape.type === 'arrow') {
        var x1 = shape.x || 0;
        var y1 = shape.y || 0;
        var x2 = typeof shape.arrowEndX === 'number' ? shape.arrowEndX : x1;
        var y2 = typeof shape.arrowEndY === 'number' ? shape.arrowEndY : y1;
        var dx = x2 - x1;
        var dy = y2 - y1;
        var dist = Math.hypot(dx, dy);
        var sw = Math.max(2, (shape.strokeWidth || 4) * scale);
        if (dist >= 4) {
          var angle = Math.atan2(dy, dx);
          var neckHalf = Math.min(dist * 0.11, Math.max(3.2, sw * 1.45));
          var headHalf = Math.min(dist * 0.28, neckHalf * 2.35);
          var headLen = Math.min(dist * 0.45, Math.max(15, headHalf * 1.85));
          var shaftLen = Math.max(2, dist - headLen);
          var whiteBorder = Math.max(2.2, sw * 0.65);

          ctx.translate(x1, y1);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(shaftLen, -neckHalf);
          ctx.lineTo(shaftLen, -headHalf);
          ctx.lineTo(dist, 0);
          ctx.lineTo(shaftLen, headHalf);
          ctx.lineTo(shaftLen, neckHalf);
          ctx.closePath();

          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.26)';
          ctx.shadowBlur = Math.max(5, sw * 1.6);
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = Math.max(1.5, sw * 0.45);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = whiteBorder * 2;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.stroke();
          ctx.restore();

          ctx.fillStyle = shape.color;
          ctx.fill();
        }
      } else if (shape.type === 'rect') {
        var rKind = shape.shapeKind || 'rect';
        var rsw = Math.max(1.5, (shape.strokeWidth || 3) * scale);
        if (rKind === 'line') {
          var lPts = getRectLineEndpoints(shape);
          var lDist = Math.hypot(lPts.x2 - lPts.x1, lPts.y2 - lPts.y1);
          if (lDist >= 2) {
            var lAng = Math.atan2(lPts.y2 - lPts.y1, lPts.x2 - lPts.x1);
            var headTrim = Math.min(lDist * 0.35, Math.max(7, rsw * 2.2));
            var sx = shape.lineArrowStart ? lPts.x1 + Math.cos(lAng) * headTrim : lPts.x1;
            var sy = shape.lineArrowStart ? lPts.y1 + Math.sin(lAng) * headTrim : lPts.y1;
            var ex = shape.lineArrowEnd ? lPts.x2 - Math.cos(lAng) * headTrim : lPts.x2;
            var ey = shape.lineArrowEnd ? lPts.y2 - Math.sin(lAng) * headTrim : lPts.y2;

            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(ex, ey);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = rsw + 2;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(ex, ey);
            ctx.strokeStyle = shape.color;
            ctx.lineWidth = rsw;
            ctx.stroke();

            if (shape.lineArrowStart) {
              drawLineArrowHead(ctx, lPts.x1, lPts.y1, lPts.x2, lPts.y2, shape.color, rsw);
            }
            if (shape.lineArrowEnd) {
              drawLineArrowHead(ctx, lPts.x2, lPts.y2, lPts.x1, lPts.y1, shape.color, rsw);
            }
          }
        } else {
          var rBox = getShapeBox(shape);
          if (rBox.width >= 2 && rBox.height >= 2) {
            if (shape.fillColor) {
              var fOp =
                typeof shape.fillOpacity === 'number'
                  ? Math.max(0, Math.min(1, shape.fillOpacity))
                  : 0.25;
              if (fOp > 0) {
                ctx.save();
                buildBasicShapePath(ctx, rKind, rBox.x, rBox.y, rBox.width, rBox.height);
                ctx.globalAlpha = fOp;
                ctx.fillStyle = shape.fillColor;
                ctx.fill();
                ctx.restore();
              }
            }
            ctx.lineJoin = rKind === 'triangle' || rKind === 'star' ? 'round' : 'miter';
            buildBasicShapePath(ctx, rKind, rBox.x, rBox.y, rBox.width, rBox.height);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = rsw + 2;
            ctx.stroke();
            buildBasicShapePath(ctx, rKind, rBox.x, rBox.y, rBox.width, rBox.height);
            ctx.strokeStyle = shape.color;
            ctx.lineWidth = rsw;
            ctx.stroke();
          }
        }
      } else if (shape.type === 'textbox') {
        var tBox = getShapeBox(shape);
        var rw = Math.max(40, tBox.width);
        var rh = Math.max(28, tBox.height);

        if (typeof shape.arrowEndX === 'number' && typeof shape.arrowEndY === 'number') {
          var cx = tBox.x + rw / 2;
          var cy = tBox.y + rh / 2;
          var ax = shape.arrowEndX;
          var ay = shape.arrowEndY;
          var adx = ax - cx;
          var ady = ay - cy;
          var aDist = Math.hypot(adx, ady);
          if (aDist > 0) {
            var tx = Math.abs(adx) > 1e-6 ? rw / 2 / Math.abs(adx) : Infinity;
            var ty = Math.abs(ady) > 1e-6 ? rh / 2 / Math.abs(ady) : Infinity;
            var tEdge = Math.min(tx, ty);
            if (tEdge < 1 && (1 - tEdge) * aDist > 6) {
              drawPointerRay(
                ctx,
                cx + adx * tEdge,
                cy + ady * tEdge,
                ax,
                ay,
                shape.color,
                blurScale
              );
            }
          }
        }

        if (!(isLiveOverlay && editingTextId === shape.id)) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
          roundRectPath(ctx, tBox.x, tBox.y, rw, rh, 6 * blurScale);
          ctx.fill();
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = Math.max(2 * blurScale, (shape.strokeWidth || 2.5 * blurScale) * scale);
          ctx.stroke();

          var txt = getTextBoxText(shape);
          var padX = 10 * blurScale;
          var padY = 8 * blurScale;
          var fontSize = Math.max(
            11 * blurScale,
            (typeof shape.fontSize === 'number' ? shape.fontSize : 15 * blurScale) * scale
          );
          var clipInset = 2 * blurScale;
          ctx.save();
          roundRectPath(
            ctx,
            tBox.x + clipInset,
            tBox.y + clipInset,
            Math.max(4 * blurScale, rw - clipInset * 2),
            Math.max(4 * blurScale, rh - clipInset * 2),
            4 * blurScale
          );
          ctx.clip();
          if (txt.trim().length > 0) {
            ctx.font = '600 ' + fontSize + 'px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#0f172a';
            ctx.textBaseline = 'top';
            drawWrappedText(
              ctx,
              txt,
              tBox.x + padX,
              tBox.y + padY,
              Math.max(16 * blurScale, rw - padX * 2),
              fontSize * 1.35,
              Math.max(12 * blurScale, rh - padY * 2),
              4 * blurScale
            );
          } else if (isLiveOverlay) {
            ctx.font = '500 ' + Math.max(11, Math.round(12 * blurScale)) + 'px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#94a3b8';
            ctx.textBaseline = 'top';
            ctx.fillText('Dvojklikem upravíte text…', tBox.x + padX, tBox.y + padY);
          }
          ctx.restore();
        }
      } else if (shape.type === 'pin') {
        var px = shape.x || 0;
        var py = shape.y || 0;
        var pr = getPinRadius(shape);

        if (
          typeof shape.arrowEndX === 'number' &&
          typeof shape.arrowEndY === 'number' &&
          Math.hypot(shape.arrowEndX - px, shape.arrowEndY - py) > pr + 6
        ) {
          var pAngle = Math.atan2(shape.arrowEndY - py, shape.arrowEndX - px);
          drawPointerRay(
            ctx,
            px + Math.cos(pAngle) * pr,
            py + Math.sin(pAngle) * pr,
            shape.arrowEndX,
            shape.arrowEndY,
            shape.color,
            blurScale
          );
        }

        ctx.shadowColor = 'rgba(15, 23, 42, 0.25)';
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fillStyle = shape.color;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.lineWidth = Math.max(2, pr * 0.14);
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 ' + Math.round(pr * 0.92) + 'px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(shape.pinNumber || 1), px, py + 0.5);
      }

      if (
        isLiveOverlay &&
        selectedId === shape.id &&
        shape.type !== 'arrow' &&
        !(shape.type === 'rect' && shape.shapeKind === 'line')
      ) {
        var sb = getShapeBox(shape);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(sb.x - 3, sb.y - 3, sb.width + 6, sb.height + 6);
        ctx.setLineDash([]);
      }

      ctx.restore();
    }
  }

  function showStandaloneToast(text) {
    if (!document.body) return;
    var el = document.createElement('div');
    el.setAttribute('data-snipmark-ignore', 'true');
    el.textContent = text;
    el.style.cssText =
      'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid rgba(52,211,153,0.45);font-family:system-ui,-apple-system,sans-serif;font-size:12px;font-weight:600;box-shadow:0 8px 24px rgba(15,23,42,0.35);opacity:1;pointer-events:none;transition:opacity 180ms ease;';
    document.body.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 220);
    }, 2400);
  }

  function showLiveToast(text, isError) {
    if (!liveState || !liveState.toastEl) return;
    var el = liveState.toastEl;
    el.textContent = text;
    el.style.background = isError ? '#7f1d1d' : '#0f172a';
    el.style.borderColor = isError ? 'rgba(248,113,113,0.45)' : 'rgba(52,211,153,0.45)';
    el.style.opacity = '1';
    if (liveState.toastTimer) clearTimeout(liveState.toastTimer);
    liveState.toastTimer = setTimeout(function () {
      if (liveState && liveState.toastEl) {
        liveState.toastEl.style.opacity = '0';
      }
    }, 2600);
  }

  function renderLiveOverlayScene() {
    if (!liveState) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var canvas = liveState.canvas;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var allShapes = liveState.draftShape ? liveState.shapes.concat([liveState.draftShape]) : liveState.shapes;
    drawLiveShapesOnContext(
      ctx,
      allShapes,
      liveState.selectedId,
      true,
      null,
      1,
      liveState.editingTextId
    );

    // Ztmavení okolo výřezu + rozměr
    var crop = liveState.draftCrop || liveState.cropRect;
    if (crop && crop.width >= 4 && crop.height >= 4) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.rect(crop.x, crop.y, crop.width, crop.height);
      ctx.fill('evenodd');

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(crop.x, crop.y, crop.width, crop.height);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(crop.x, crop.y, crop.width, crop.height);
      ctx.setLineDash([]);

      // Rohové úchyty výřezu
      var corners = [
        [crop.x, crop.y],
        [crop.x + crop.width, crop.y],
        [crop.x, crop.y + crop.height],
        [crop.x + crop.width, crop.y + crop.height],
      ];
      ctx.fillStyle = '#2563eb';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      for (var c = 0; c < corners.length; c++) {
        ctx.fillRect(corners[c][0] - 4, corners[c][1] - 4, 8, 8);
        ctx.strokeRect(corners[c][0] - 4, corners[c][1] - 4, 8, 8);
      }

      // Rozměr výřezu
      var dimLabel = Math.round(crop.width) + ' × ' + Math.round(crop.height) + ' px';
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      var textW = ctx.measureText(dimLabel).width + 14;
      var badgeX = Math.max(8, Math.min(w - textW - 8, crop.x));
      var badgeY = crop.y >= 28 ? crop.y - 24 : crop.y + crop.height + 6;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fillRect(badgeX, badgeY, textW, 20);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(dimLabel, badgeX + 7, badgeY + 10);
      ctx.restore();
    }

    // Živé CSS backdrop-filter vrstvy pro blur objekty
    var blurLayer = liveState.blurLayer;
    blurLayer.innerHTML = '';
    for (var i = 0; i < allShapes.length; i++) {
      var sh = allShapes[i];
      if (sh.type !== 'blur') continue;
      var box = getShapeBox(sh);
      if (box.width < 2 || box.height < 2) continue;
      var div = document.createElement('div');
      div.setAttribute('data-snipmark-ignore', 'true');
      div.style.position = 'absolute';
      div.style.pointerEvents = 'none';
      div.style.left = box.x + 'px';
      div.style.top = box.y + 'px';
      div.style.width = box.width + 'px';
      div.style.height = box.height + 'px';
      div.style.borderRadius = '2px';
      var br = sh.blurRadius || 6;
      div.style.backdropFilter = 'blur(' + br + 'px)';
      div.style.webkitBackdropFilter = 'blur(' + br + 'px)';
      div.style.backgroundColor =
        sh.blurMode === 'pixelate' ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.08)';
      blurLayer.appendChild(div);
    }

    syncLiveTextEditorOverlay();
    syncLiveArrowHandlesAndMiniBar();
    syncLiveToolbarState();
  }

  function syncLiveTextEditorOverlay() {
    if (!liveState || !liveState.textEditorEl || !liveState.editingTextId) return;
    var shape = null;
    for (var i = 0; i < liveState.shapes.length; i++) {
      if (liveState.shapes[i].id === liveState.editingTextId && liveState.shapes[i].type === 'textbox') {
        shape = liveState.shapes[i];
        break;
      }
    }
    if (!shape) {
      closeLiveTextEditor(false);
      return;
    }
    var box = getShapeBox(shape);
    var w = Math.max(100, box.width);
    var h = Math.max(40, box.height);
    var wrap = liveState.textEditorEl;
    wrap.style.left = box.x + 'px';
    wrap.style.top = box.y + 'px';
    wrap.style.width = w + 'px';
    wrap.style.height = h + 'px';
    wrap.style.minHeight = h + 'px';
    wrap.style.borderColor = shape.color;
    wrap.style.borderWidth = Math.max(2, shape.strokeWidth || 2.5) + 'px';
    var ta = wrap.querySelector('textarea');
    if (ta) {
      ta.style.fontSize = (shape.fontSize || 15) + 'px';
      ta.style.height = 'auto';
      ta.style.height = Math.max(20, Math.max(h - 18, ta.scrollHeight)) + 'px';
    }
  }

  function closeLiveTextEditor(commit) {
    if (!liveState || !liveState.textEditorEl) return;
    if (liveState.textEditorEl.parentNode) {
      liveState.textEditorEl.parentNode.removeChild(liveState.textEditorEl);
    }
    liveState.textEditorEl = null;
    liveState.editingTextId = null;
    if (commit) {
      renderLiveOverlayScene();
    }
  }

  function openLiveTextEditor(shapeId) {
    if (!liveState) return;
    closeLiveTextEditor(false);
    var shape = null;
    for (var i = 0; i < liveState.shapes.length; i++) {
      if (liveState.shapes[i].id === shapeId && liveState.shapes[i].type === 'textbox') {
        shape = liveState.shapes[i];
        break;
      }
    }
    if (!shape) return;

    liveState.editingTextId = shape.id;
    liveState.selectedId = shape.id;
    renderLiveOverlayScene();

    var box = getShapeBox(shape);
    var initW = Math.max(100, box.width);
    var initH = Math.max(40, box.height);
    var wrap = document.createElement('div');
    wrap.setAttribute('data-snipmark-ignore', 'true');
    wrap.style.cssText =
      'position:absolute;z-index:20;pointer-events:auto;overflow-y:auto;overflow-x:hidden;background:#ffffff;border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,0.24);padding:7px 10px;box-sizing:border-box;border:' +
      Math.max(2, shape.strokeWidth || 2.5) +
      'px solid ' +
      shape.color +
      ';left:' +
      box.x +
      'px;top:' +
      box.y +
      'px;width:' +
      initW +
      'px;height:' +
      initH +
      'px;min-height:' +
      initH +
      'px;';
    wrap.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });

    var ta = document.createElement('textarea');
    ta.rows = 1;
    ta.placeholder = 'Napište text (Esc / klik mimo uloží)…';
    ta.value = getTextBoxText(shape);
    ta.style.cssText =
      'display:block;width:100%;padding:0;margin:0;border:none;outline:none;resize:none;overflow:hidden;background:transparent;color:#0f172a;font-family:system-ui,-apple-system,sans-serif;font-weight:600;line-height:1.35;font-size:' +
      (shape.fontSize || 15) +
      'px;';

    var syncSizeAndValue = function () {
      var val = ta.value;
      shape.text = val;
      if (shape.blocks && shape.blocks.length) {
        var updated = false;
        for (var b = 0; b < shape.blocks.length; b++) {
          if (shape.blocks[b].kind === 'text') {
            shape.blocks[b].text = val;
            updated = true;
            break;
          }
        }
        if (!updated) {
          shape.blocks.unshift({ id: 'tb-' + Date.now(), kind: 'text', text: val });
        }
      } else {
        shape.blocks = [{ id: 'tb-' + Date.now(), kind: 'text', text: val }];
      }

      ta.style.height = 'auto';
      var nextTaH = Math.max(Math.round((shape.fontSize || 15) * 1.45), ta.scrollHeight);
      var prevH = shape.height || 40;
      var totalH = Math.max(prevH, nextTaH + 18);
      if (totalH !== prevH) {
        shape.height = totalH;
        renderLiveOverlayScene();
      } else {
        ta.style.height = Math.max(20, prevH - 18) + 'px';
        wrap.style.height = Math.max(40, prevH) + 'px';
        wrap.style.minHeight = Math.max(40, prevH) + 'px';
      }
    };

    ta.addEventListener('input', syncSizeAndValue);
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        closeLiveTextEditor(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeLiveTextEditor(true);
      }
    });

    wrap.appendChild(ta);
    liveState.textEditorLayer.appendChild(wrap);
    liveState.textEditorEl = wrap;
    syncSizeAndValue();
    setTimeout(function () {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 0);
  }

  function syncLiveArrowHandlesAndMiniBar() {
    if (!liveState) return;
    var layer = liveState.handlesLayer;
    layer.innerHTML = '';
    var selected = null;
    for (var i = 0; i < liveState.shapes.length; i++) {
      if (liveState.shapes[i].id === liveState.selectedId) {
        selected = liveState.shapes[i];
        break;
      }
    }
    if (!selected) return;

    if (selected.type === 'arrow' || (selected.type === 'rect' && selected.shapeKind === 'line')) {
      var epPts =
        selected.type === 'rect'
          ? getRectLineEndpoints(selected)
          : {
              x1: selected.x || 0,
              y1: selected.y || 0,
              x2: typeof selected.arrowEndX === 'number' ? selected.arrowEndX : selected.x || 0,
              y2: typeof selected.arrowEndY === 'number' ? selected.arrowEndY : selected.y || 0,
            };

      var h1 = document.createElement('div');
      h1.setAttribute('data-snipmark-ignore', 'true');
      h1.title = selected.type === 'arrow' ? 'Tažením posunete začátek šipky' : 'Tažením posunete začátek čáry';
      h1.style.cssText =
        'position:absolute;width:16px;height:16px;border-radius:9999px;background:#fff;border:2px solid #0f172a;box-shadow:0 2px 6px rgba(0,0,0,0.28);cursor:grab;pointer-events:auto;left:' +
        (epPts.x1 - 8) +
        'px;top:' +
        (epPts.y1 - 8) +
        'px;';
      h1.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        liveState.history.push(cloneShapes(liveState.shapes));
        liveState.mode = 'moving_arrow_start';
        liveState.canvas.setPointerCapture(e.pointerId);
      });
      layer.appendChild(h1);

      var h2 = document.createElement('div');
      h2.setAttribute('data-snipmark-ignore', 'true');
      h2.title = selected.type === 'arrow' ? 'Tažením namíříte hrot šipky' : 'Tažením posunete konec čáry';
      h2.style.cssText =
        'position:absolute;width:18px;height:18px;border-radius:9999px;background:#fbbf24;border:2px solid #0f172a;box-shadow:0 2px 6px rgba(0,0,0,0.28);cursor:grab;pointer-events:auto;left:' +
        (epPts.x2 - 9) +
        'px;top:' +
        (epPts.y2 - 9) +
        'px;';
      h2.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        liveState.history.push(cloneShapes(liveState.shapes));
        liveState.mode = 'moving_arrow_end';
        liveState.canvas.setPointerCapture(e.pointerId);
      });
      layer.appendChild(h2);
    }

    var box = getShapeBox(selected);

    // Rohový resize úchyt pro změnu velikosti (blur, plošný tvar, textbox, pin)
    if (
      selected.type === 'blur' ||
      (selected.type === 'rect' && selected.shapeKind !== 'line') ||
      selected.type === 'textbox' ||
      selected.type === 'pin'
    ) {
      var resizeHandle = document.createElement('div');
      resizeHandle.setAttribute('data-snipmark-ignore', 'true');
      resizeHandle.title = 'Tažením zvětšíte nebo zmenšíte';
      resizeHandle.style.cssText =
        'position:absolute;width:14px;height:14px;border-radius:3px;background:#ffffff;border:2px solid #2563eb;box-shadow:0 2px 6px rgba(0,0,0,0.24);cursor:nwse-resize;pointer-events:auto;left:' +
        (box.x + box.width - 7) +
        'px;top:' +
        (box.y + box.height - 7) +
        'px;';
      resizeHandle.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        liveState.history.push(cloneShapes(liveState.shapes));
        liveState.origShape = cloneShapes([selected])[0];
        var cRect = liveState.canvas.getBoundingClientRect();
        liveState.dragStart = {
          x: Math.max(0, Math.min(cRect.width, e.clientX - cRect.left)),
          y: Math.max(0, Math.min(cRect.height, e.clientY - cRect.top)),
        };
        liveState.mode = 'resizing_se';
        liveState.canvas.setPointerCapture(e.pointerId);
      });
      layer.appendChild(resizeHandle);
    }

    // Zlatý úchyt pro vytažení směrového paprsku se šipkou z kolíčku nebo textového pole
    if (selected.type === 'pin' || selected.type === 'textbox') {
      var defX =
        selected.type === 'pin'
          ? (selected.x || 0) + getPinRadius(selected) + 14
          : box.x + box.width + 14;
      var defY = selected.type === 'pin' ? selected.y || 0 : box.y + box.height / 2;
      var rayX = typeof selected.arrowEndX === 'number' ? selected.arrowEndX : defX;
      var rayY = typeof selected.arrowEndY === 'number' ? selected.arrowEndY : defY;

      var rayHandle = document.createElement('div');
      rayHandle.setAttribute('data-snipmark-ignore', 'true');
      rayHandle.title =
        selected.type === 'pin'
          ? 'Tažením vypustíte paprsek se šipkou z bodu'
          : 'Tažením vypustíte paprsek se šipkou z textového pole';
      rayHandle.style.cssText =
        'position:absolute;width:15px;height:15px;border-radius:9999px;background:#fbbf24;border:2px solid #0f172a;box-shadow:0 2px 6px rgba(0,0,0,0.28);cursor:grab;pointer-events:auto;left:' +
        (rayX - 7.5) +
        'px;top:' +
        (rayY - 7.5) +
        'px;';
      rayHandle.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        liveState.history.push(cloneShapes(liveState.shapes));
        liveState.mode = 'pulling_pin_arrow';
        liveState.canvas.setPointerCapture(e.pointerId);
      });
      layer.appendChild(rayHandle);
    }

    var barPad = selected.type === 'rect' ? 190 : 110;
    var bar = document.createElement('div');
    bar.setAttribute('data-snipmark-ignore', 'true');
    var barTop = box.y >= 54 ? box.y - 40 : Math.min(window.innerHeight - 48, box.y + box.height + 10);
    bar.style.cssText =
      'position:absolute;transform:translateX(-50%);background:#0f172a;color:#fff;padding:4px 8px;border-radius:8px;box-shadow:0 6px 18px rgba(15,23,42,0.35);border:1px solid #334155;display:flex;align-items:center;gap:5px;white-space:nowrap;pointer-events:auto;font-family:system-ui,-apple-system,sans-serif;font-size:11px;left:' +
      Math.max(barPad, Math.min(window.innerWidth - barPad, box.x + box.width / 2)) +
      'px;top:' +
      Math.max(8, barTop) +
      'px;';
    bar.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });

    function mkMiniBtn(text, title, onClick, styleExtra) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      if (title) b.title = title;
      b.style.cssText =
        'padding:2px 7px;border-radius:5px;border:none;background:#1e293b;color:#fff;font-size:11px;font-weight:600;cursor:pointer;' +
        (styleExtra || '');
      b.addEventListener('click', onClick);
      return b;
    }

    if (selected.type === 'blur') {
      bar.appendChild(
        mkMiniBtn(
          (selected.blurMode || 'gaussian') === 'gaussian' ? 'Rozmazání' : 'Mozaika',
          'Přepnout rozmazání / mozaika',
          function () {
            liveState.history.push(cloneShapes(liveState.shapes));
            var nextMode = (selected.blurMode || 'gaussian') === 'gaussian' ? 'pixelate' : 'gaussian';
            selected.blurMode = nextMode;
            liveState.activeBlurMode = nextMode;
            renderLiveOverlayScene();
          }
        )
      );
      bar.appendChild(
        mkMiniBtn(
          (selected.blurRadius || 6) + 'px',
          'Přepnout sílu rozmazání',
          function () {
            liveState.history.push(cloneShapes(liveState.shapes));
            var cur = selected.blurRadius || 6;
            var idx = LIVE_BLUR_STEPS.indexOf(cur);
            var nextRadius = LIVE_BLUR_STEPS[(idx + 1) % LIVE_BLUR_STEPS.length];
            selected.blurRadius = nextRadius;
            liveState.activeBlurRadius = nextRadius;
            renderLiveOverlayScene();
          },
          'font-family:ui-monospace,monospace;'
        )
      );
    } else if (selected.type === 'arrow' || selected.type === 'rect' || selected.type === 'pen' || selected.type === 'highlighter') {
      if (selected.type === 'rect') {
        var curKind = selected.shapeKind || 'rect';
        var curFill = selected.fillColor || null;
        var curOpacity = typeof selected.fillOpacity === 'number' ? selected.fillOpacity : 0.25;
        LIVE_SHAPE_KINDS.forEach(function (opt) {
          var sbBtn = document.createElement('button');
          sbBtn.type = 'button';
          sbBtn.title = 'Změnit tvar na: ' + opt.label;
          sbBtn.innerHTML = opt.svg;
          sbBtn.style.cssText =
            'display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:5px;border:none;cursor:pointer;' +
            (curKind === opt.id ? 'background:#2563eb;color:#ffffff;' : 'background:transparent;color:#cbd5e1;');
          sbBtn.addEventListener('click', function () {
            liveState.history.push(cloneShapes(liveState.shapes));
            liveState.activeShapeKind = opt.id;
            var updated = convertRectShapeKind(selected, opt.id);
            for (var si = 0; si < liveState.shapes.length; si++) {
              if (liveState.shapes[si].id === selected.id) {
                liveState.shapes[si] = updated;
                break;
              }
            }
            renderLiveOverlayScene();
          });
          bar.appendChild(sbBtn);
        });
        var sepRect1 = document.createElement('div');
        sepRect1.style.cssText = 'width:1px;height:14px;background:#334155;margin:0 2px;';
        bar.appendChild(sepRect1);

        if (curKind === 'line') {
          bar.appendChild(
            mkMiniBtn(
              '←',
              'Šipka vlevo',
              function () {
                liveState.history.push(cloneShapes(liveState.shapes));
                selected.lineArrowStart = !selected.lineArrowStart;
                liveState.activeLineArrowStart = Boolean(selected.lineArrowStart);
                renderLiveOverlayScene();
              },
              selected.lineArrowStart ? 'background:#2563eb;color:#fff;' : 'background:#1e293b;color:#cbd5e1;'
            )
          );
          bar.appendChild(
            mkMiniBtn(
              '→',
              'Šipka vpravo',
              function () {
                liveState.history.push(cloneShapes(liveState.shapes));
                selected.lineArrowEnd = !selected.lineArrowEnd;
                liveState.activeLineArrowEnd = Boolean(selected.lineArrowEnd);
                renderLiveOverlayScene();
              },
              selected.lineArrowEnd ? 'background:#2563eb;color:#fff;' : 'background:#1e293b;color:#cbd5e1;'
            )
          );
        } else {
          bar.appendChild(
            mkMiniBtn(
              'Bez',
              'Bez výplně',
              function () {
                liveState.history.push(cloneShapes(liveState.shapes));
                selected.fillColor = null;
                liveState.activeFillColor = null;
                renderLiveOverlayScene();
              },
              !curFill ? 'background:#334155;color:#fff;border:1px solid #94a3b8;' : 'background:#1e293b;color:#94a3b8;'
            )
          );
          LIVE_COLORS.forEach(function (hex) {
            var fb = document.createElement('button');
            fb.type = 'button';
            fb.title = 'Výplň ' + hex;
            fb.style.cssText =
              'width:14px;height:14px;border-radius:3px;cursor:pointer;background:' +
              hex +
              ';border:1px solid ' +
              (curFill === hex ? '#ffffff' : '#475569') +
              ';';
            fb.addEventListener('click', function () {
              liveState.history.push(cloneShapes(liveState.shapes));
              var nextOp = curOpacity > 0 ? curOpacity : 0.25;
              selected.fillColor = hex;
              selected.fillOpacity = nextOp;
              liveState.activeFillColor = hex;
              liveState.activeFillOpacity = nextOp;
              renderLiveOverlayScene();
            });
            bar.appendChild(fb);
          });
          if (curFill) {
            bar.appendChild(
              mkMiniBtn('−', 'Snížit krytí výplně', function () {
                liveState.history.push(cloneShapes(liveState.shapes));
                var nextOp = Math.max(0.1, Math.round((curOpacity - 0.15) * 100) / 100);
                selected.fillOpacity = nextOp;
                liveState.activeFillOpacity = nextOp;
                renderLiveOverlayScene();
              }, 'width:18px;padding:2px 0;')
            );
            var opSpan = document.createElement('span');
            opSpan.textContent = Math.round(curOpacity * 100) + '%';
            opSpan.style.cssText = 'font-family:ui-monospace,monospace;font-size:10px;';
            bar.appendChild(opSpan);
            bar.appendChild(
              mkMiniBtn('+', 'Zvýšit krytí výplně', function () {
                liveState.history.push(cloneShapes(liveState.shapes));
                var nextOp = Math.min(1, Math.round((curOpacity + 0.15) * 100) / 100);
                selected.fillOpacity = nextOp;
                liveState.activeFillOpacity = nextOp;
                renderLiveOverlayScene();
              }, 'width:18px;padding:2px 0;')
            );
          }
        }
        var sepRect2 = document.createElement('div');
        sepRect2.style.cssText = 'width:1px;height:14px;background:#334155;margin:0 2px;';
        bar.appendChild(sepRect2);
      }

      var defaultW = selected.type === 'highlighter' ? 18 : selected.type === 'rect' ? 3 : 4;
      var minW = selected.type === 'highlighter' ? 8 : 2;
      var maxW = selected.type === 'highlighter' ? 36 : 16;
      var stepW = selected.type === 'highlighter' ? 3 : 1;
      bar.appendChild(
        mkMiniBtn('−', 'Zmenšit tloušťku', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.strokeWidth = Math.max(minW, (selected.strokeWidth || defaultW) - stepW);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
      var swSpan = document.createElement('span');
      swSpan.textContent = (selected.strokeWidth || defaultW) + 'px';
      swSpan.style.fontFamily = 'ui-monospace,monospace';
      bar.appendChild(swSpan);
      bar.appendChild(
        mkMiniBtn('+', 'Zvětšit tloušťku', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.strokeWidth = Math.min(maxW, (selected.strokeWidth || defaultW) + stepW);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
    } else if (selected.type === 'pin') {
      bar.appendChild(
        mkMiniBtn('−', 'Zmenšit bod', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.radius = Math.max(11, (selected.radius || 23) - 2);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
      var pinSpan = document.createElement('span');
      pinSpan.textContent = Math.round((selected.radius || 23) * 2) + 'px';
      pinSpan.style.fontFamily = 'ui-monospace,monospace';
      bar.appendChild(pinSpan);
      bar.appendChild(
        mkMiniBtn('+', 'Zvětšit bod', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.radius = Math.min(80, (selected.radius || 23) + 2);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
      if (typeof selected.arrowEndX === 'number') {
        bar.appendChild(
          mkMiniBtn('Zrušit šipku', 'Odebrat paprsek se šipkou', function () {
            liveState.history.push(cloneShapes(liveState.shapes));
            delete selected.arrowEndX;
            delete selected.arrowEndY;
            renderLiveOverlayScene();
          })
        );
      }
    } else if (selected.type === 'textbox') {
      bar.appendChild(
        mkMiniBtn('Upravit text', 'Upravit obsah textového pole', function () {
          openLiveTextEditor(selected.id);
        })
      );
      bar.appendChild(
        mkMiniBtn('−', 'Zmenšit písmo', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.fontSize = Math.max(10, (selected.fontSize || 15) - 2);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
      var fsSpan = document.createElement('span');
      fsSpan.textContent = (selected.fontSize || 15) + 'px';
      fsSpan.style.fontFamily = 'ui-monospace,monospace';
      bar.appendChild(fsSpan);
      bar.appendChild(
        mkMiniBtn('+', 'Zvětšit písmo', function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          selected.fontSize = Math.min(72, (selected.fontSize || 15) + 2);
          renderLiveOverlayScene();
        }, 'width:20px;padding:2px 0;')
      );
      if (typeof selected.arrowEndX === 'number') {
        bar.appendChild(
          mkMiniBtn('Zrušit šipku', 'Odebrat paprsek se šipkou', function () {
            liveState.history.push(cloneShapes(liveState.shapes));
            delete selected.arrowEndX;
            delete selected.arrowEndY;
            renderLiveOverlayScene();
          })
        );
      }
    }

    bar.appendChild(
      mkMiniBtn(
        'Smazat',
        'Smazat vybraný prvek (Delete)',
        function () {
          liveState.history.push(cloneShapes(liveState.shapes));
          if (liveState.editingTextId === selected.id) {
            closeLiveTextEditor(false);
          }
          liveState.shapes = liveState.shapes.filter(function (s) {
            return s.id !== selected.id;
          });
          liveState.selectedId = null;
          renderLiveOverlayScene();
        },
        'background:rgba(225,29,72,0.25);color:#fda4af;'
      )
    );

    layer.appendChild(bar);
  }

  function syncLiveToolbarState() {
    if (!liveState) return;
    var toolBtns = liveState.toolbar.querySelectorAll('button[data-live-tool]');
    for (var i = 0; i < toolBtns.length; i++) {
      var btn = toolBtns[i];
      var tid = btn.getAttribute('data-live-tool');
      var active = tid === liveState.activeTool;
      btn.style.background = active ? '#2563eb' : 'transparent';
      btn.style.color = active ? '#ffffff' : '#cbd5e1';
    }
    var selectedShape = null;
    if (liveState.selectedId) {
      for (var sc = 0; sc < liveState.shapes.length; sc++) {
        if (liveState.shapes[sc].id === liveState.selectedId) {
          selectedShape = liveState.shapes[sc];
          break;
        }
      }
    }
    var selectedColor = selectedShape && selectedShape.type !== 'blur' && selectedShape.color ? selectedShape.color : null;
    var activeSwatch = selectedColor || liveState.activeColor;
    var colorBtns = liveState.toolbar.querySelectorAll('button[data-live-color]');
    for (var j = 0; j < colorBtns.length; j++) {
      var cb = colorBtns[j];
      var hex = cb.getAttribute('data-live-color');
      var isSel = hex === activeSwatch;
      cb.style.outline = isSel ? '2px solid #3b82f6' : 'none';
      cb.style.outlineOffset = isSel ? '1px' : '0';
      cb.style.borderColor = isSel ? '#ffffff' : '#475569';
    }

    if (liveState.rectStrip) {
      var showRectStrip = liveState.activeTool === 'rect' || (selectedShape && selectedShape.type === 'rect');
      liveState.rectStrip.style.display = showRectStrip ? 'inline-flex' : 'none';
      if (showRectStrip) {
        var selRect = selectedShape && selectedShape.type === 'rect' ? selectedShape : null;
        var curKind = selRect ? selRect.shapeKind || 'rect' : liveState.activeShapeKind;
        var curFill = selRect ? selRect.fillColor || null : liveState.activeFillColor;
        var curOpacity =
          selRect && typeof selRect.fillOpacity === 'number'
            ? selRect.fillOpacity
            : liveState.activeFillOpacity;
        var curArrowStart = selRect ? Boolean(selRect.lineArrowStart) : liveState.activeLineArrowStart;
        var curArrowEnd = selRect ? Boolean(selRect.lineArrowEnd) : liveState.activeLineArrowEnd;

        var shapeBtns = liveState.rectStrip.querySelectorAll('button[data-live-shape-kind]');
        for (var sk = 0; sk < shapeBtns.length; sk++) {
          var sbtn = shapeBtns[sk];
          var sActive = sbtn.getAttribute('data-live-shape-kind') === curKind;
          sbtn.style.background = sActive ? '#2563eb' : 'transparent';
          sbtn.style.color = sActive ? '#ffffff' : '#cbd5e1';
        }
        if (liveState.rectLineArrowsWrap) {
          liveState.rectLineArrowsWrap.style.display = curKind === 'line' ? 'inline-flex' : 'none';
          if (liveState.rectArrowStartBtn) {
            liveState.rectArrowStartBtn.style.background = curArrowStart ? '#2563eb' : '#1e293b';
            liveState.rectArrowStartBtn.style.color = curArrowStart ? '#ffffff' : '#cbd5e1';
          }
          if (liveState.rectArrowEndBtn) {
            liveState.rectArrowEndBtn.style.background = curArrowEnd ? '#2563eb' : '#1e293b';
            liveState.rectArrowEndBtn.style.color = curArrowEnd ? '#ffffff' : '#cbd5e1';
          }
        }
        if (liveState.rectFillWrap) {
          liveState.rectFillWrap.style.display = curKind === 'line' ? 'none' : 'inline-flex';
          if (liveState.rectNoFillBtn) {
            liveState.rectNoFillBtn.style.borderColor = !curFill ? '#ffffff' : '#475569';
            liveState.rectNoFillBtn.style.background = !curFill ? '#334155' : '#1e293b';
          }
          var fillBtns = liveState.rectFillWrap.querySelectorAll('button[data-live-fill]');
          for (var fk = 0; fk < fillBtns.length; fk++) {
            var fbtn = fillBtns[fk];
            var fHex = fbtn.getAttribute('data-live-fill');
            fbtn.style.borderColor = curFill === fHex ? '#ffffff' : '#475569';
            fbtn.style.outline = curFill === fHex ? '1px solid #60a5fa' : 'none';
          }
          if (liveState.rectOpacityWrap) {
            liveState.rectOpacityWrap.style.display = curFill ? 'inline-flex' : 'none';
            if (liveState.rectOpacityInput) {
              liveState.rectOpacityInput.value = String(Math.round(curOpacity * 100));
            }
            if (liveState.rectOpacityLabel) {
              liveState.rectOpacityLabel.textContent = Math.round(curOpacity * 100) + '%';
            }
          }
        }
      }
    }

    if (liveState.blurStrip) {
      var showBlurStrip = liveState.activeTool === 'blur' || (selectedShape && selectedShape.type === 'blur');
      liveState.blurStrip.style.display = showBlurStrip ? 'inline-flex' : 'none';
      if (showBlurStrip) {
        var selBlur = selectedShape && selectedShape.type === 'blur' ? selectedShape : null;
        var curBlurMode = selBlur ? selBlur.blurMode || 'gaussian' : liveState.activeBlurMode;
        var curBlurRadius = selBlur ? selBlur.blurRadius || 6 : liveState.activeBlurRadius;
        if (liveState.blurGaussianBtn) {
          liveState.blurGaussianBtn.style.background = curBlurMode === 'gaussian' ? '#2563eb' : 'transparent';
          liveState.blurGaussianBtn.style.color = curBlurMode === 'gaussian' ? '#ffffff' : '#cbd5e1';
        }
        if (liveState.blurPixelateBtn) {
          liveState.blurPixelateBtn.style.background = curBlurMode === 'pixelate' ? '#2563eb' : 'transparent';
          liveState.blurPixelateBtn.style.color = curBlurMode === 'pixelate' ? '#ffffff' : '#cbd5e1';
        }
        var blurStepBtns = liveState.blurStrip.querySelectorAll('button[data-live-blur-step]');
        for (var bk = 0; bk < blurStepBtns.length; bk++) {
          var bbtn = blurStepBtns[bk];
          var bVal = parseInt(bbtn.getAttribute('data-live-blur-step'), 10);
          var bAct = bVal === curBlurRadius;
          bbtn.style.background = bAct ? '#2563eb' : '#1e293b';
          bbtn.style.color = bAct ? '#ffffff' : '#cbd5e1';
          bbtn.style.borderColor = bAct ? '#3b82f6' : '#334155';
        }
      }
    }

    if (liveState.clearCropBtn) {
      liveState.clearCropBtn.style.display = liveState.cropRect ? 'inline-flex' : 'none';
    }
    liveState.canvas.style.cursor =
      liveState.mode === 'moving'
        ? 'grabbing'
        : liveState.activeTool === 'eraser'
        ? 'cell'
        : liveState.hoveredId && liveState.activeTool !== 'crop'
        ? 'grab'
        : liveState.activeTool === 'select'
        ? 'default'
        : 'crosshair';
  }

  function renderBakedLiveExport(mimeType) {
    if (!liveState) return Promise.reject(new Error('No active live overlay'));
    var vw = Math.max(1, window.innerWidth);
    var vh = Math.max(1, window.innerHeight);
    var snapshotShapes = cloneShapes(liveState.shapes);
    var snapshotCrop = liveState.cropRect
      ? {
          x: liveState.cropRect.x,
          y: liveState.cropRect.y,
          width: liveState.cropRect.width,
          height: liveState.cropRect.height,
        }
      : null;

    return captureViaDom(0).then(function (bgDataUrl) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          var scaleX = img.width / vw;
          var scaleY = img.height / vh;

          var cleanCanvas = document.createElement('canvas');
          cleanCanvas.width = img.width;
          cleanCanvas.height = img.height;
          var cleanCtx = cleanCanvas.getContext('2d');
          cleanCtx.drawImage(img, 0, 0);

          var fullCanvas = document.createElement('canvas');
          fullCanvas.width = img.width;
          fullCanvas.height = img.height;
          var fullCtx = fullCanvas.getContext('2d');
          fullCtx.drawImage(img, 0, 0);

          var scaledShapes = snapshotShapes.map(function (s) {
            var copy = cloneShapes([s])[0];
            copy.strokeWidth = (s.strokeWidth || 4) * scaleX;
            if (typeof s.x === 'number') copy.x = s.x * scaleX;
            if (typeof s.y === 'number') copy.y = s.y * scaleY;
            if (typeof s.width === 'number') copy.width = s.width * scaleX;
            if (typeof s.height === 'number') copy.height = s.height * scaleY;
            if (typeof s.arrowEndX === 'number') copy.arrowEndX = s.arrowEndX * scaleX;
            if (typeof s.arrowEndY === 'number') copy.arrowEndY = s.arrowEndY * scaleY;
            if (typeof s.radius === 'number') copy.radius = s.radius * scaleX;
            if (s.type === 'textbox' || typeof s.fontSize === 'number') {
              copy.fontSize = (typeof s.fontSize === 'number' ? s.fontSize : 15) * scaleX;
            }
            if (s.points) {
              copy.points = s.points.map(function (p) {
                return { x: p.x * scaleX, y: p.y * scaleY };
              });
            }
            return copy;
          });

          drawLiveShapesOnContext(fullCtx, scaledShapes, null, false, cleanCanvas, scaleX, null);

          var outCanvas = fullCanvas;
          if (snapshotCrop && snapshotCrop.width >= 6 && snapshotCrop.height >= 6) {
            var sx = Math.max(0, Math.round(snapshotCrop.x * scaleX));
            var sy = Math.max(0, Math.round(snapshotCrop.y * scaleY));
            var sw = Math.min(img.width - sx, Math.max(1, Math.round(snapshotCrop.width * scaleX)));
            var sh = Math.min(img.height - sy, Math.max(1, Math.round(snapshotCrop.height * scaleY)));
            outCanvas = document.createElement('canvas');
            outCanvas.width = sw;
            outCanvas.height = sh;
            var outCtx = outCanvas.getContext('2d');
            if (mimeType === 'image/jpeg' || mimeType === 'dataurl/jpeg') {
              outCtx.fillStyle = '#ffffff';
              outCtx.fillRect(0, 0, sw, sh);
            }
            outCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
          } else if (mimeType === 'image/jpeg' || mimeType === 'dataurl/jpeg') {
            outCanvas = document.createElement('canvas');
            outCanvas.width = fullCanvas.width;
            outCanvas.height = fullCanvas.height;
            var jCtx = outCanvas.getContext('2d');
            jCtx.fillStyle = '#ffffff';
            jCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
            jCtx.drawImage(fullCanvas, 0, 0);
          }

          if (
            mimeType === 'dataurl/jpeg' ||
            mimeType === 'dataurl/png' ||
            mimeType === 'dataurl/png-with-size'
          ) {
            var outW = outCanvas.width;
            var outH = outCanvas.height;
            var outUrl =
              mimeType === 'dataurl/jpeg'
                ? outCanvas.toDataURL('image/jpeg', 0.92)
                : outCanvas.toDataURL('image/png');
            cleanCanvas.width = 0;
            fullCanvas.width = 0;
            if (outCanvas !== fullCanvas) outCanvas.width = 0;
            if (mimeType === 'dataurl/png-with-size') {
              resolve({ dataUrl: outUrl, width: outW, height: outH });
            } else {
              resolve(outUrl);
            }
            return;
          }

          outCanvas.toBlob(
            function (blob) {
              cleanCanvas.width = 0;
              fullCanvas.width = 0;
              if (outCanvas !== fullCanvas) outCanvas.width = 0;
              if (blob) {
                resolve(blob);
              } else {
                reject(new Error('Canvas toBlob failed'));
              }
            },
            mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png',
            0.92
          );
        };
        img.onerror = reject;
        img.src = bgDataUrl;
      });
    });
  }

  function exportLiveOverlay(action) {
    if (!liveState || liveState.isExporting) return;
    closeLiveTextEditor(true);
    liveState.isExporting = true;

    if (action === 'copy') {
      var blobPromise = renderBakedLiveExport('image/png').finally(function () {
        if (liveState) liveState.isExporting = false;
      });

      var copySucceeded = false;
      if (navigator.clipboard && window.ClipboardItem) {
        try {
          navigator.clipboard
            .write([new ClipboardItem({ 'image/png': blobPromise })])
            .then(function () {
              copySucceeded = true;
              showLiveToast('Výstřižek zkopírován do schránky (Ctrl+C).', false);
            })
            .catch(function () {
              blobPromise
                .then(function (blob) {
                  return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                })
                .then(function () {
                  showLiveToast('Výstřižek zkopírován do schránky (Ctrl+C).', false);
                })
                .catch(function () {
                  if (!copySucceeded) {
                    showLiveToast('Prohlížeč nepovolil zápis do schránky.', true);
                  }
                });
            });
          return;
        } catch (syncErr) {
          // Fallback pro prohlížeče vyžadující vyřešený Blob
        }
      }

      blobPromise
        .then(function (blob) {
          if (navigator.clipboard && window.ClipboardItem) {
            return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(function () {
              showLiveToast('Výstřižek zkopírován do schránky (Ctrl+C).', false);
            });
          }
          showLiveToast('Tento prohlížeč nepodporuje kopírování obrázků.', true);
        })
        .catch(function () {
          showLiveToast('Kopírování do schránky se nezdařilo.', true);
        });
      return;
    }

    if (action === 'save') {
      var fmt = liveState.saveFormat || 'image/png';
      var ext = fmt === 'image/jpeg' ? 'jpg' : 'png';
      var dataUrlType = fmt === 'image/jpeg' ? 'dataurl/jpeg' : 'dataurl/png';
      renderBakedLiveExport(dataUrlType)
        .then(function (outDataUrl) {
          var link = document.createElement('a');
          link.href = outDataUrl;
          link.download = 'snipmark-live-' + Date.now() + '.' + ext;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);

          window.dispatchEvent(
            new CustomEvent('snipmark:saved', {
              detail: {
                dataUrl: outDataUrl,
                format: fmt,
                crop: liveState ? liveState.cropRect : null,
                shapesCount: liveState ? liveState.shapes.length : 0,
              },
            })
          );
          showLiveToast('Výstřižek uložen jako ' + ext.toUpperCase() + '.', false);
        })
        .catch(function () {
          showLiveToast('Nepodařilo se uložit výstřižek.', true);
        })
        .finally(function () {
          if (liveState) liveState.isExporting = false;
        });
      return;
    }

    if (action === 'editor') {
      var vw = Math.max(1, window.innerWidth);
      var vh = Math.max(1, window.innerHeight);
      var snapshotShapes = cloneShapes(liveState.shapes);
      var snapshotCrop = liveState.cropRect
        ? {
            x: liveState.cropRect.x,
            y: liveState.cropRect.y,
            width: liveState.cropRect.width,
            height: liveState.cropRect.height,
          }
        : null;

      captureViaDom(0)
        .then(function (bgDataUrl) {
          return new Promise(function (resolve, reject) {
            var img = new Image();
            img.onload = function () {
              var scaleX = img.width / vw;
              var scaleY = img.height / vh;
              var offsetX = 0;
              var offsetY = 0;
              var finalBgUrl = bgDataUrl;

              if (snapshotCrop && snapshotCrop.width >= 6 && snapshotCrop.height >= 6) {
                offsetX = snapshotCrop.x;
                offsetY = snapshotCrop.y;
                var sx = Math.max(0, Math.round(snapshotCrop.x * scaleX));
                var sy = Math.max(0, Math.round(snapshotCrop.y * scaleY));
                var sw = Math.min(img.width - sx, Math.max(1, Math.round(snapshotCrop.width * scaleX)));
                var sh = Math.min(img.height - sy, Math.max(1, Math.round(snapshotCrop.height * scaleY)));
                var cropCanvas = document.createElement('canvas');
                cropCanvas.width = sw;
                cropCanvas.height = sh;
                cropCanvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
                finalBgUrl = cropCanvas.toDataURL('image/png');
                cropCanvas.width = 0;
              }

              var editorShapes = snapshotShapes.map(function (s) {
                var copy = cloneShapes([s])[0];
                copy.strokeWidth = Math.round((s.strokeWidth || 4) * scaleX);
                if (typeof s.x === 'number') copy.x = (s.x - offsetX) * scaleX;
                if (typeof s.y === 'number') copy.y = (s.y - offsetY) * scaleY;
                if (typeof s.width === 'number') copy.width = s.width * scaleX;
                if (typeof s.height === 'number') copy.height = s.height * scaleY;
                if (typeof s.arrowEndX === 'number') copy.arrowEndX = (s.arrowEndX - offsetX) * scaleX;
                if (typeof s.arrowEndY === 'number') copy.arrowEndY = (s.arrowEndY - offsetY) * scaleY;
                if (typeof s.radius === 'number') copy.radius = s.radius * scaleX;
                if (typeof s.fontSize === 'number') copy.fontSize = Math.round(s.fontSize * scaleX);
                if (s.points) {
                  copy.points = s.points.map(function (p) {
                    return { x: (p.x - offsetX) * scaleX, y: (p.y - offsetY) * scaleY };
                  });
                }
                return copy;
              });

              resolve({ dataUrl: finalBgUrl, shapes: editorShapes });
            };
            img.onerror = reject;
            img.src = bgDataUrl;
          });
        })
        .then(function (payload) {
          closeLiveOverlay();
          openOverlay(payload.dataUrl, payload.shapes);
        })
        .catch(function () {
          if (liveState) liveState.isExporting = false;
          showLiveToast('Nepodařilo se otevřít snímek v editoru.', true);
        });
    }
  }

  function clampToolbarPosition(toolbar, left, top) {
    var rect = toolbar.getBoundingClientRect();
    var w = rect.width || 480;
    var h = rect.height || 46;
    return {
      x: Math.max(8, Math.min(window.innerWidth - w - 8, left)),
      y: Math.max(8, Math.min(window.innerHeight - h - 8, top)),
    };
  }

  function syncLiveHostSaveUI() {
    if (!liveState) return;
    var enabled = Boolean(config.saveEnabled);
    var label = config.saveLabel || 'Uložit do aplikace';
    if (liveState.hostSaveBtn) {
      liveState.hostSaveBtn.style.display = enabled ? 'inline-flex' : 'none';
      liveState.hostSaveBtn.title = label + ' — uloží snímek i s odkazem na stránku';
      if (liveState.hostSaveBtnLabel) {
        liveState.hostSaveBtnLabel.textContent = liveState.isSavingToHost ? 'Ukládám…' : label;
      }
    }
    if (liveState.editorBtn) {
      if (enabled) {
        liveState.editorBtn.style.background = '#1e293b';
        liveState.editorBtn.style.border = '1px solid #334155';
      } else {
        liveState.editorBtn.style.background = '#2563eb';
        liveState.editorBtn.style.border = 'none';
      }
    }
    if (!enabled && liveState.savePopoverOpen) {
      closeLiveSavePopover();
    }
  }

  function closeLiveSavePopover() {
    if (!liveState) return;
    liveState.savePopoverOpen = false;
    if (liveState.savePopoverEl) {
      liveState.savePopoverEl.style.display = 'none';
    }
    if (liveState.savePopoverErrorEl) {
      liveState.savePopoverErrorEl.style.display = 'none';
      liveState.savePopoverErrorEl.textContent = '';
    }
  }

  function positionLiveSavePopover() {
    if (!liveState || !liveState.savePopoverEl || !liveState.hostSaveBtn) return;
    var pop = liveState.savePopoverEl;
    var btnRect = liveState.hostSaveBtn.getBoundingClientRect();
    var popW = 310;
    var popH = pop.offsetHeight || 190;
    var left = Math.max(8, Math.min(window.innerWidth - popW - 8, btnRect.right - popW));
    var spaceBelow = window.innerHeight - btnRect.bottom - 12;
    var top =
      spaceBelow >= popH || btnRect.top < popH + 16
        ? Math.min(window.innerHeight - popH - 8, btnRect.bottom + 8)
        : Math.max(8, btnRect.top - popH - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function openLiveSavePopover() {
    if (!liveState || !liveState.savePopoverEl) return;
    closeLiveTextEditor(true);
    liveState.savePopoverOpen = true;
    if (liveState.savePopoverErrorEl) {
      liveState.savePopoverErrorEl.style.display = 'none';
      liveState.savePopoverErrorEl.textContent = '';
    }
    liveState.savePopoverEl.style.display = 'block';
    positionLiveSavePopover();
    if (liveState.saveNoteInput) {
      setTimeout(function () {
        if (liveState && liveState.saveNoteInput) {
          liveState.saveNoteInput.focus();
          liveState.saveNoteInput.setSelectionRange(
            liveState.saveNoteInput.value.length,
            liveState.saveNoteInput.value.length
          );
        }
      }, 20);
    }
  }

  function submitLiveHostSave(closeAfterSave) {
    if (!liveState || liveState.isExporting || liveState.isSavingToHost) return;
    var shouldClose = Boolean(closeAfterSave);
    closeLiveTextEditor(true);
    var noteVal = liveState.saveNoteInput ? liveState.saveNoteInput.value.trim() : '';
    liveState.saveDraftNote = noteVal;
    liveState.isSavingToHost = true;
    liveState.isExporting = true;
    if (liveState.savePopoverErrorEl) {
      liveState.savePopoverErrorEl.style.display = 'none';
      liveState.savePopoverErrorEl.textContent = '';
    }
    if (liveState.saveCancelBtn) {
      liveState.saveCancelBtn.disabled = true;
    }
    if (liveState.saveSubmitBtn) {
      liveState.saveSubmitBtn.disabled = true;
      liveState.saveSubmitBtn.textContent = shouldClose ? 'Uložit' : 'Ukládám…';
    }
    if (liveState.saveCloseSubmitBtn) {
      liveState.saveCloseSubmitBtn.disabled = true;
      liveState.saveCloseSubmitBtn.textContent = shouldClose ? 'Ukládám…' : 'Uložit a zavřít';
    }
    if (liveState.hostSaveBtn) {
      liveState.hostSaveBtn.disabled = true;
    }
    syncLiveHostSaveUI();

    renderBakedLiveExport('dataurl/png-with-size')
      .then(function (result) {
        return dispatchHostSave({
          imageDataUrl: result.dataUrl,
          mimeType: 'image/png',
          width: result.width,
          height: result.height,
          note: noteVal,
          capturedAt: new Date().toISOString(),
        });
      })
      .then(function (ack) {
        if (!liveState) return;
        if (ack && ack.ok) {
          liveState.saveDraftNote = '';
          if (liveState.saveNoteInput) liveState.saveNoteInput.value = '';
          closeLiveSavePopover();
          if (shouldClose) {
            closeLiveOverlay();
            showStandaloneToast('Uloženo do aplikace.');
          } else {
            showLiveToast('Uloženo do aplikace.', false);
          }
        } else {
          var errMsg = (ack && ack.error) || 'Uložení do aplikace se nezdařilo.';
          if (liveState.savePopoverErrorEl) {
            liveState.savePopoverErrorEl.textContent = errMsg;
            liveState.savePopoverErrorEl.style.display = 'block';
          }
          positionLiveSavePopover();
          showLiveToast(errMsg, true);
        }
      })
      .catch(function () {
        if (!liveState) return;
        var errMsg = 'Nepodařilo se připravit snímek pro uložení.';
        if (liveState.savePopoverErrorEl) {
          liveState.savePopoverErrorEl.textContent = errMsg;
          liveState.savePopoverErrorEl.style.display = 'block';
        }
        showLiveToast(errMsg, true);
      })
      .finally(function () {
        if (!liveState) return;
        liveState.isSavingToHost = false;
        liveState.isExporting = false;
        if (liveState.saveCancelBtn) {
          liveState.saveCancelBtn.disabled = false;
        }
        if (liveState.saveSubmitBtn) {
          liveState.saveSubmitBtn.disabled = false;
          liveState.saveSubmitBtn.textContent = 'Uložit';
        }
        if (liveState.saveCloseSubmitBtn) {
          liveState.saveCloseSubmitBtn.disabled = false;
          liveState.saveCloseSubmitBtn.textContent = 'Uložit a zavřít';
        }
        if (liveState.hostSaveBtn) {
          liveState.hostSaveBtn.disabled = false;
        }
        syncLiveHostSaveUI();
      });
  }

  function closeLiveOverlay() {
    if (!liveState) return;
    closeLiveTextEditor(false);
    closeLiveSavePopover();
    if (liveState.toastTimer) clearTimeout(liveState.toastTimer);
    if (liveState.resizeHandler) {
      window.removeEventListener('resize', liveState.resizeHandler);
    }
    if (liveState.root && liveState.root.parentNode) {
      liveState.root.parentNode.removeChild(liveState.root);
    }
    liveState = null;
    setWidgetVisible(true);
  }

  function openLiveOverlay() {
    closeDelayMenu();
    closeOverlay();
    if (liveState) {
      closeLiveOverlay();
      return;
    }

    setWidgetVisible(false);

    var root = document.createElement('div');
    root.setAttribute('data-snipmark-ignore', 'true');
    root.style.cssText =
      'position:fixed;inset:0;z-index:2147483645;user-select:none;font-family:system-ui,-apple-system,sans-serif;';

    var blurLayer = document.createElement('div');
    blurLayer.setAttribute('data-snipmark-ignore', 'true');
    blurLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;';
    root.appendChild(blurLayer);

    var canvas = document.createElement('canvas');
    canvas.setAttribute('data-snipmark-ignore', 'true');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;';
    root.appendChild(canvas);

    var handlesLayer = document.createElement('div');
    handlesLayer.setAttribute('data-snipmark-ignore', 'true');
    handlesLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:35;';
    root.appendChild(handlesLayer);

    var textEditorLayer = document.createElement('div');
    textEditorLayer.setAttribute('data-snipmark-ignore', 'true');
    textEditorLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:30;';
    root.appendChild(textEditorLayer);

    var toolbar = document.createElement('div');
    toolbar.setAttribute('data-snipmark-ignore', 'true');
    toolbar.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483646;background:#0f172a;color:#fff;padding:7px 10px;border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,0.38);border:1px solid #334155;display:flex;align-items:center;gap:6px;flex-wrap:wrap;max-width:96vw;';
    toolbar.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });

    // Úchyt pro přetažení plovoucí lišty kamkoli po obrazovce
    var dragHandle = document.createElement('button');
    dragHandle.type = 'button';
    dragHandle.title = 'Tažením přesunete lištu kamkoli po obrazovce';
    dragHandle.setAttribute('aria-label', 'Přesunout lištu');
    dragHandle.innerHTML = GRIP_SVG;
    dragHandle.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;width:22px;height:30px;border-radius:6px;border:none;background:transparent;color:#94a3b8;cursor:grab;padding:0;flex-shrink:0;';
    dragHandle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !liveState) return;
      e.preventDefault();
      e.stopPropagation();
      var rect = toolbar.getBoundingClientRect();
      toolbar.style.transform = 'none';
      toolbar.style.left = rect.left + 'px';
      toolbar.style.top = rect.top + 'px';
      liveState.toolbarCustomPos = { x: rect.left, y: rect.top };
      dragHandle.style.cursor = 'grabbing';

      var startX = e.clientX;
      var startY = e.clientY;
      var origX = rect.left;
      var origY = rect.top;

      var onMove = function (ev) {
        if (!liveState) return;
        var clamped = clampToolbarPosition(toolbar, origX + (ev.clientX - startX), origY + (ev.clientY - startY));
        toolbar.style.left = clamped.x + 'px';
        toolbar.style.top = clamped.y + 'px';
        liveState.toolbarCustomPos = clamped;
      };
      var onUp = function () {
        dragHandle.style.cursor = 'grab';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
    toolbar.appendChild(dragHandle);

    LIVE_TOOLS.forEach(function (tool) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-live-tool', tool.id);
      btn.title = tool.label;
      btn.setAttribute('aria-label', tool.label);
      btn.innerHTML = TOOL_ICONS[tool.id];
      btn.style.cssText =
        'display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;border:none;cursor:pointer;transition:background 120ms ease,color 120ms ease;';
      btn.addEventListener('click', function () {
        if (!liveState) return;
        liveState.activeTool = tool.id;
        if (tool.id !== 'textbox') {
          closeLiveTextEditor(true);
        }
        syncLiveToolbarState();
      });
      toolbar.appendChild(btn);
    });

    var clearCropBtn = document.createElement('button');
    clearCropBtn.type = 'button';
    clearCropBtn.textContent = 'Zrušit výřez';
    clearCropBtn.style.cssText =
      'display:none;align-items:center;padding:5px 8px;border-radius:7px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    clearCropBtn.addEventListener('click', function () {
      if (!liveState) return;
      liveState.cropRect = null;
      renderLiveOverlayScene();
    });
    toolbar.appendChild(clearCropBtn);

    var sep1 = document.createElement('div');
    sep1.style.cssText = 'width:1px;height:20px;background:#334155;margin:0 2px;';
    toolbar.appendChild(sep1);

    LIVE_COLORS.forEach(function (hex) {
      var cb = document.createElement('button');
      cb.type = 'button';
      cb.setAttribute('data-live-color', hex);
      cb.title = 'Barva ' + hex;
      cb.setAttribute('aria-label', 'Barva ' + hex);
      cb.style.cssText =
        'width:18px;height:18px;border-radius:5px;border:1px solid #475569;cursor:pointer;background:' +
        hex +
        ';';
      cb.addEventListener('click', function () {
        if (!liveState) return;
        liveState.activeColor = hex;
        if (liveState.selectedId) {
          for (var sIdx = 0; sIdx < liveState.shapes.length; sIdx++) {
            var sel = liveState.shapes[sIdx];
            if (sel.id === liveState.selectedId) {
              if (sel.type !== 'blur' && sel.color !== hex) {
                liveState.history.push(cloneShapes(liveState.shapes));
                sel.color = hex;
              }
              break;
            }
          }
        }
        renderLiveOverlayScene();
      });
      toolbar.appendChild(cb);
    });

    var rectStrip = document.createElement('div');
    rectStrip.style.cssText = 'display:none;align-items:center;gap:5px;';
    var rectSep = document.createElement('div');
    rectSep.style.cssText = 'width:1px;height:20px;background:#334155;';
    rectStrip.appendChild(rectSep);

    var shapeKindWrap = document.createElement('div');
    shapeKindWrap.style.cssText =
      'display:inline-flex;align-items:center;gap:2px;background:rgba(30,41,59,0.85);padding:2px;border-radius:7px;border:1px solid #334155;';
    LIVE_SHAPE_KINDS.forEach(function (opt) {
      var skBtn = document.createElement('button');
      skBtn.type = 'button';
      skBtn.setAttribute('data-live-shape-kind', opt.id);
      skBtn.title = opt.label;
      skBtn.innerHTML = opt.svg;
      skBtn.style.cssText =
        'display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:5px;border:none;cursor:pointer;';
      skBtn.addEventListener('click', function () {
        if (!liveState) return;
        liveState.activeShapeKind = opt.id;
        if (liveState.selectedId) {
          for (var i = 0; i < liveState.shapes.length; i++) {
            if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
              liveState.history.push(cloneShapes(liveState.shapes));
              liveState.shapes[i] = convertRectShapeKind(liveState.shapes[i], opt.id);
              break;
            }
          }
        }
        renderLiveOverlayScene();
      });
      shapeKindWrap.appendChild(skBtn);
    });
    rectStrip.appendChild(shapeKindWrap);

    var rectLineArrowsWrap = document.createElement('div');
    rectLineArrowsWrap.style.cssText = 'display:none;align-items:center;gap:3px;';
    var rectArrowStartBtn = document.createElement('button');
    rectArrowStartBtn.type = 'button';
    rectArrowStartBtn.textContent = '←';
    rectArrowStartBtn.title = 'Šipka vlevo';
    rectArrowStartBtn.style.cssText =
      'padding:3px 7px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:11px;font-weight:700;cursor:pointer;';
    rectArrowStartBtn.addEventListener('click', function () {
      if (!liveState) return;
      var selRect = null;
      for (var i = 0; i < liveState.shapes.length; i++) {
        if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
          selRect = liveState.shapes[i];
          break;
        }
      }
      var next = selRect ? !selRect.lineArrowStart : !liveState.activeLineArrowStart;
      liveState.activeLineArrowStart = next;
      if (selRect) {
        liveState.history.push(cloneShapes(liveState.shapes));
        selRect.lineArrowStart = next;
      }
      renderLiveOverlayScene();
    });
    rectLineArrowsWrap.appendChild(rectArrowStartBtn);

    var rectArrowEndBtn = document.createElement('button');
    rectArrowEndBtn.type = 'button';
    rectArrowEndBtn.textContent = '→';
    rectArrowEndBtn.title = 'Šipka vpravo';
    rectArrowEndBtn.style.cssText =
      'padding:3px 7px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:11px;font-weight:700;cursor:pointer;';
    rectArrowEndBtn.addEventListener('click', function () {
      if (!liveState) return;
      var selRect = null;
      for (var i = 0; i < liveState.shapes.length; i++) {
        if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
          selRect = liveState.shapes[i];
          break;
        }
      }
      var next = selRect ? !selRect.lineArrowEnd : !liveState.activeLineArrowEnd;
      liveState.activeLineArrowEnd = next;
      if (selRect) {
        liveState.history.push(cloneShapes(liveState.shapes));
        selRect.lineArrowEnd = next;
      }
      renderLiveOverlayScene();
    });
    rectLineArrowsWrap.appendChild(rectArrowEndBtn);
    rectStrip.appendChild(rectLineArrowsWrap);

    var rectFillWrap = document.createElement('div');
    rectFillWrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;';
    var fillLbl = document.createElement('span');
    fillLbl.textContent = 'Výplň';
    fillLbl.style.cssText = 'font-size:11px;color:#94a3b8;';
    rectFillWrap.appendChild(fillLbl);

    var rectNoFillBtn = document.createElement('button');
    rectNoFillBtn.type = 'button';
    rectNoFillBtn.title = 'Bez výplně';
    rectNoFillBtn.innerHTML =
      '<span style="display:block;width:11px;height:1.5px;background:#fb7185;transform:rotate(-45deg);"></span>';
    rectNoFillBtn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:4px;border:1px solid #475569;background:#1e293b;cursor:pointer;';
    rectNoFillBtn.addEventListener('click', function () {
      if (!liveState) return;
      liveState.activeFillColor = null;
      if (liveState.selectedId) {
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
            liveState.history.push(cloneShapes(liveState.shapes));
            liveState.shapes[i].fillColor = null;
            break;
          }
        }
      }
      renderLiveOverlayScene();
    });
    rectFillWrap.appendChild(rectNoFillBtn);

    LIVE_COLORS.forEach(function (hex) {
      var fb = document.createElement('button');
      fb.type = 'button';
      fb.setAttribute('data-live-fill', hex);
      fb.title = 'Výplň ' + hex;
      fb.style.cssText =
        'width:15px;height:15px;border-radius:4px;border:1px solid #475569;cursor:pointer;background:' +
        hex +
        ';';
      fb.addEventListener('click', function () {
        if (!liveState) return;
        var selRect = null;
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
            selRect = liveState.shapes[i];
            break;
          }
        }
        var baseOp =
          selRect && typeof selRect.fillOpacity === 'number'
            ? selRect.fillOpacity
            : liveState.activeFillOpacity;
        var nextOp = baseOp > 0 ? baseOp : 0.25;
        liveState.activeFillColor = hex;
        liveState.activeFillOpacity = nextOp;
        if (selRect) {
          liveState.history.push(cloneShapes(liveState.shapes));
          selRect.fillColor = hex;
          selRect.fillOpacity = nextOp;
        }
        renderLiveOverlayScene();
      });
      rectFillWrap.appendChild(fb);
    });

    var rectOpacityWrap = document.createElement('div');
    rectOpacityWrap.style.cssText = 'display:none;align-items:center;gap:4px;margin-left:2px;';
    var rectOpacityInput = document.createElement('input');
    rectOpacityInput.type = 'range';
    rectOpacityInput.min = '5';
    rectOpacityInput.max = '100';
    rectOpacityInput.step = '5';
    rectOpacityInput.value = '25';
    rectOpacityInput.setAttribute('aria-label', 'Průhlednost výplně');
    rectOpacityInput.style.cssText = 'width:56px;cursor:pointer;accent-color:#3b82f6;';
    rectOpacityInput.addEventListener('pointerdown', function () {
      if (!liveState || !liveState.selectedId) return;
      for (var i = 0; i < liveState.shapes.length; i++) {
        if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
          liveState.history.push(cloneShapes(liveState.shapes));
          break;
        }
      }
    });
    rectOpacityInput.addEventListener('input', function () {
      if (!liveState) return;
      var op = Math.max(0.05, Math.min(1, Number(rectOpacityInput.value) / 100));
      liveState.activeFillOpacity = op;
      if (liveState.selectedId) {
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'rect') {
            liveState.shapes[i].fillOpacity = op;
            break;
          }
        }
      }
      renderLiveOverlayScene();
    });
    rectOpacityWrap.appendChild(rectOpacityInput);

    var rectOpacityLabel = document.createElement('span');
    rectOpacityLabel.textContent = '25%';
    rectOpacityLabel.style.cssText =
      'font-size:11px;font-family:ui-monospace,monospace;color:#cbd5e1;width:30px;';
    rectOpacityWrap.appendChild(rectOpacityLabel);

    rectFillWrap.appendChild(rectOpacityWrap);
    rectStrip.appendChild(rectFillWrap);
    toolbar.appendChild(rectStrip);

    var blurStrip = document.createElement('div');
    blurStrip.style.cssText = 'display:none;align-items:center;gap:5px;';
    var blurSep = document.createElement('div');
    blurSep.style.cssText = 'width:1px;height:20px;background:#334155;';
    blurStrip.appendChild(blurSep);

    var blurModeWrap = document.createElement('div');
    blurModeWrap.style.cssText =
      'display:inline-flex;align-items:center;gap:2px;background:rgba(30,41,59,0.85);padding:2px;border-radius:7px;border:1px solid #334155;';
    var blurGaussianBtn = document.createElement('button');
    blurGaussianBtn.type = 'button';
    blurGaussianBtn.textContent = 'Rozmazání';
    blurGaussianBtn.style.cssText =
      'padding:3px 7px;border-radius:5px;border:none;font-size:11px;font-weight:600;cursor:pointer;';
    blurGaussianBtn.addEventListener('click', function () {
      if (!liveState) return;
      liveState.activeBlurMode = 'gaussian';
      if (liveState.selectedId) {
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'blur') {
            liveState.history.push(cloneShapes(liveState.shapes));
            liveState.shapes[i].blurMode = 'gaussian';
            break;
          }
        }
      }
      renderLiveOverlayScene();
    });
    blurModeWrap.appendChild(blurGaussianBtn);

    var blurPixelateBtn = document.createElement('button');
    blurPixelateBtn.type = 'button';
    blurPixelateBtn.textContent = 'Mozaika';
    blurPixelateBtn.style.cssText =
      'padding:3px 7px;border-radius:5px;border:none;font-size:11px;font-weight:600;cursor:pointer;';
    blurPixelateBtn.addEventListener('click', function () {
      if (!liveState) return;
      liveState.activeBlurMode = 'pixelate';
      if (liveState.selectedId) {
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'blur') {
            liveState.history.push(cloneShapes(liveState.shapes));
            liveState.shapes[i].blurMode = 'pixelate';
            break;
          }
        }
      }
      renderLiveOverlayScene();
    });
    blurModeWrap.appendChild(blurPixelateBtn);
    blurStrip.appendChild(blurModeWrap);

    LIVE_BLUR_STEPS.forEach(function (stepVal) {
      var bBtn = document.createElement('button');
      bBtn.type = 'button';
      bBtn.setAttribute('data-live-blur-step', String(stepVal));
      bBtn.textContent = stepVal + 'px';
      bBtn.style.cssText =
        'padding:3px 6px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-family:ui-monospace,monospace;font-size:11px;font-weight:600;cursor:pointer;';
      bBtn.addEventListener('click', function () {
        if (!liveState) return;
        liveState.activeBlurRadius = stepVal;
        if (liveState.selectedId) {
          for (var i = 0; i < liveState.shapes.length; i++) {
            if (liveState.shapes[i].id === liveState.selectedId && liveState.shapes[i].type === 'blur') {
              liveState.history.push(cloneShapes(liveState.shapes));
              liveState.shapes[i].blurRadius = stepVal;
              break;
            }
          }
        }
        renderLiveOverlayScene();
      });
      blurStrip.appendChild(bBtn);
    });
    toolbar.appendChild(blurStrip);

    var sep2 = document.createElement('div');
    sep2.style.cssText = 'width:1px;height:20px;background:#334155;margin:0 2px;';
    toolbar.appendChild(sep2);

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.title = 'Zkopírovat stránku nebo výřez do schránky (Ctrl+C)';
    copyBtn.textContent = 'Kopírovat (Ctrl+C)';
    copyBtn.style.cssText =
      'display:inline-flex;align-items:center;gap:5px;padding:6px 10px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
    copyBtn.addEventListener('click', function () {
      exportLiveOverlay('copy');
    });
    toolbar.appendChild(copyBtn);

    var formatBtn = document.createElement('button');
    formatBtn.type = 'button';
    formatBtn.title = 'Přepnout formát uložení (PNG / JPG)';
    formatBtn.textContent = 'PNG';
    formatBtn.style.cssText =
      'display:inline-flex;align-items:center;padding:6px 8px;border-radius:8px 0 0 8px;border:1px solid #334155;border-right:none;background:#0f172a;color:#cbd5e1;font-family:ui-monospace,monospace;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;';
    formatBtn.addEventListener('click', function () {
      if (!liveState) return;
      liveState.saveFormat = liveState.saveFormat === 'image/png' ? 'image/jpeg' : 'image/png';
      formatBtn.textContent = liveState.saveFormat === 'image/jpeg' ? 'JPG' : 'PNG';
    });

    var saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.title = 'Uložit výstřižek do souboru';
    saveBtn.textContent = 'Uložit';
    saveBtn.style.cssText =
      'display:inline-flex;align-items:center;gap:5px;padding:6px 10px;border-radius:0 8px 8px 0;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
    saveBtn.addEventListener('click', function () {
      exportLiveOverlay('save');
    });

    var saveGroup = document.createElement('div');
    saveGroup.style.cssText = 'display:inline-flex;align-items:stretch;';
    saveGroup.appendChild(formatBtn);
    saveGroup.appendChild(saveBtn);
    toolbar.appendChild(saveGroup);

    var editorBtn = document.createElement('button');
    editorBtn.type = 'button';
    editorBtn.title = 'Otevřít výstřižek v plném editoru SnipMark';
    editorBtn.textContent = 'Otevřít v editoru';
    editorBtn.style.cssText =
      'display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:8px;border:none;background:#2563eb;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
    editorBtn.addEventListener('click', function () {
      exportLiveOverlay('editor');
    });
    toolbar.appendChild(editorBtn);

    var hostSaveBtn = document.createElement('button');
    hostSaveBtn.type = 'button';
    hostSaveBtn.title = (config.saveLabel || 'Uložit do aplikace') + ' — uloží snímek i s odkazem na stránku';
    hostSaveBtn.style.cssText =
      'display:' +
      (config.saveEnabled ? 'inline-flex' : 'none') +
      ';align-items:center;gap:6px;padding:6px 12px;border-radius:8px;border:none;background:#2563eb;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
    hostSaveBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>';
    var hostSaveBtnLabel = document.createElement('span');
    hostSaveBtnLabel.textContent = config.saveLabel || 'Uložit do aplikace';
    hostSaveBtn.appendChild(hostSaveBtnLabel);
    hostSaveBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!liveState) return;
      if (liveState.savePopoverOpen) {
        closeLiveSavePopover();
      } else {
        openLiveSavePopover();
      }
    });
    toolbar.appendChild(hostSaveBtn);

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.title = 'Ukončit živou vrstvu (Esc)';
    closeBtn.innerHTML = '✕';
    closeBtn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:7px;border:none;background:transparent;color:#94a3b8;font-size:14px;cursor:pointer;';
    closeBtn.addEventListener('click', closeLiveOverlay);
    toolbar.appendChild(closeBtn);

    root.appendChild(toolbar);

    var savePopoverEl = document.createElement('div');
    savePopoverEl.setAttribute('data-snipmark-ignore', 'true');
    savePopoverEl.style.cssText =
      'position:fixed;display:none;width:392px;max-width:calc(100vw - 16px);z-index:2147483647;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:12px;padding:12px;box-shadow:0 16px 36px rgba(15,23,42,0.45);box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;';
    savePopoverEl.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    savePopoverEl.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submitLiveHostSave(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (!liveState || !liveState.isSavingToHost) {
          closeLiveSavePopover();
        }
      }
    });

    var popTitle = document.createElement('div');
    popTitle.textContent = 'Poznámka ke snímku';
    popTitle.style.cssText = 'font-size:12px;font-weight:600;color:#f8fafc;margin-bottom:6px;';
    savePopoverEl.appendChild(popTitle);

    var saveNoteInput = document.createElement('textarea');
    saveNoteInput.rows = 3;
    saveNoteInput.maxLength = 2000;
    saveNoteInput.placeholder = 'Volitelně popište, čeho se snímek týká…';
    saveNoteInput.style.cssText =
      'width:100%;box-sizing:border-box;resize:vertical;min-height:64px;max-height:150px;padding:8px 10px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-family:inherit;font-size:12px;line-height:1.45;outline:none;';
    saveNoteInput.addEventListener('input', function () {
      if (liveState) liveState.saveDraftNote = saveNoteInput.value;
    });
    savePopoverEl.appendChild(saveNoteInput);

    var savePopoverErrorEl = document.createElement('div');
    savePopoverErrorEl.style.cssText =
      'display:none;margin-top:8px;padding:6px 8px;border-radius:6px;background:rgba(127,29,29,0.55);border:1px solid rgba(248,113,113,0.45);color:#fecaca;font-size:11px;line-height:1.35;';
    savePopoverEl.appendChild(savePopoverErrorEl);

    var popFooter = document.createElement('div');
    popFooter.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;';

    var popHint = document.createElement('span');
    popHint.textContent = 'Ctrl+Enter uloží';
    popHint.style.cssText = 'font-size:11px;color:#94a3b8;';
    popFooter.appendChild(popHint);

    var popBtns = document.createElement('div');
    popBtns.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex-shrink:0;';

    var saveCancelBtn = document.createElement('button');
    saveCancelBtn.type = 'button';
    saveCancelBtn.textContent = 'Zrušit';
    saveCancelBtn.style.cssText =
      'padding:6px 10px;border-radius:7px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex-shrink:0;';
    saveCancelBtn.addEventListener('click', function () {
      if (liveState && liveState.isSavingToHost) return;
      closeLiveSavePopover();
    });
    popBtns.appendChild(saveCancelBtn);

    var saveSubmitBtn = document.createElement('button');
    saveSubmitBtn.type = 'button';
    saveSubmitBtn.textContent = 'Uložit';
    saveSubmitBtn.style.cssText =
      'padding:6px 10px;border-radius:7px;border:1px solid #475569;background:#334155;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;';
    saveSubmitBtn.addEventListener('click', function () {
      submitLiveHostSave(false);
    });
    popBtns.appendChild(saveSubmitBtn);

    var saveCloseSubmitBtn = document.createElement('button');
    saveCloseSubmitBtn.type = 'button';
    saveCloseSubmitBtn.textContent = 'Uložit a zavřít';
    saveCloseSubmitBtn.style.cssText =
      'padding:6px 12px;border-radius:7px;border:none;background:#2563eb;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;';
    saveCloseSubmitBtn.addEventListener('click', function () {
      submitLiveHostSave(true);
    });
    popBtns.appendChild(saveCloseSubmitBtn);

    popFooter.appendChild(popBtns);
    savePopoverEl.appendChild(popFooter);
    root.appendChild(savePopoverEl);

    var toastEl = document.createElement('div');
    toastEl.setAttribute('data-snipmark-ignore', 'true');
    toastEl.style.cssText =
      'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid rgba(52,211,153,0.45);font-size:12px;font-weight:600;box-shadow:0 8px 24px rgba(15,23,42,0.35);opacity:0;pointer-events:none;transition:opacity 180ms ease;';
    root.appendChild(toastEl);

    document.body.appendChild(root);

    liveState = {
      root: root,
      blurLayer: blurLayer,
      canvas: canvas,
      handlesLayer: handlesLayer,
      textEditorLayer: textEditorLayer,
      textEditorEl: null,
      editingTextId: null,
      toolbar: toolbar,
      toolbarCustomPos: null,
      saveFormat: 'image/png',
      clearCropBtn: clearCropBtn,
      editorBtn: editorBtn,
      hostSaveBtn: hostSaveBtn,
      hostSaveBtnLabel: hostSaveBtnLabel,
      savePopoverEl: savePopoverEl,
      savePopoverOpen: false,
      saveNoteInput: saveNoteInput,
      savePopoverErrorEl: savePopoverErrorEl,
      saveCancelBtn: saveCancelBtn,
      saveSubmitBtn: saveSubmitBtn,
      saveCloseSubmitBtn: saveCloseSubmitBtn,
      saveDraftNote: '',
      isSavingToHost: false,
      toastEl: toastEl,
      toastTimer: null,
      activeTool: 'textbox',
      activeColor: '#ef4444',
      activeShapeKind: 'rect',
      activeFillColor: null,
      activeFillOpacity: 0.25,
      activeLineArrowStart: false,
      activeLineArrowEnd: false,
      activeBlurRadius: 6,
      activeBlurMode: 'gaussian',
      rectStrip: rectStrip,
      rectLineArrowsWrap: rectLineArrowsWrap,
      rectArrowStartBtn: rectArrowStartBtn,
      rectArrowEndBtn: rectArrowEndBtn,
      rectFillWrap: rectFillWrap,
      rectNoFillBtn: rectNoFillBtn,
      rectOpacityWrap: rectOpacityWrap,
      rectOpacityInput: rectOpacityInput,
      rectOpacityLabel: rectOpacityLabel,
      blurStrip: blurStrip,
      blurGaussianBtn: blurGaussianBtn,
      blurPixelateBtn: blurPixelateBtn,
      shapes: [],
      history: [],
      draftShape: null,
      cropRect: null,
      draftCrop: null,
      selectedId: null,
      hoveredId: null,
      mode: 'none',
      dragStart: { x: 0, y: 0 },
      origShape: null,
      origCrop: null,
      isExporting: false,
      resizeHandler: function () {
        if (liveState && liveState.toolbarCustomPos) {
          var clamped = clampToolbarPosition(
            toolbar,
            liveState.toolbarCustomPos.x,
            liveState.toolbarCustomPos.y
          );
          toolbar.style.left = clamped.x + 'px';
          toolbar.style.top = clamped.y + 'px';
          liveState.toolbarCustomPos = clamped;
        }
        if (liveState && liveState.savePopoverOpen) {
          positionLiveSavePopover();
        }
        renderLiveOverlayScene();
      },
    };
    syncLiveHostSaveUI();

    window.addEventListener('resize', liveState.resizeHandler);

    function getPt(e) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
        y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
      };
    }

    function pushUndo() {
      if (!liveState) return;
      liveState.history.push(cloneShapes(liveState.shapes));
      if (liveState.history.length > 30) liveState.history.shift();
    }

    canvas.addEventListener('dblclick', function (e) {
      if (!liveState) return;
      var pt = getPt(e);
      var hit = findLiveShapeAtPoint(liveState.shapes, pt.x, pt.y);
      if (hit && hit.type === 'textbox') {
        openLiveTextEditor(hit.id);
      }
    });

    canvas.addEventListener('pointerdown', function (e) {
      if (!liveState || e.button !== 0) return;
      if (liveState.editingTextId) {
        closeLiveTextEditor(true);
      }
      canvas.setPointerCapture(e.pointerId);
      var pt = getPt(e);
      liveState.dragStart = pt;

      if (liveState.activeTool === 'crop') {
        var existingCrop = liveState.cropRect;
        if (
          existingCrop &&
          pt.x >= existingCrop.x &&
          pt.x <= existingCrop.x + existingCrop.width &&
          pt.y >= existingCrop.y &&
          pt.y <= existingCrop.y + existingCrop.height
        ) {
          liveState.mode = 'moving_crop';
          liveState.origCrop = {
            x: existingCrop.x,
            y: existingCrop.y,
            width: existingCrop.width,
            height: existingCrop.height,
          };
        } else {
          liveState.mode = 'cropping';
          liveState.draftCrop = { x: pt.x, y: pt.y, width: 1, height: 1 };
        }
        renderLiveOverlayScene();
        return;
      }

      if (liveState.activeTool === 'eraser') {
        liveState.mode = 'erasing';
        var eraseHit = findLiveShapeAtPoint(liveState.shapes, pt.x, pt.y);
        if (eraseHit) {
          pushUndo();
          liveState.shapes = liveState.shapes.filter(function (s) {
            return s.id !== eraseHit.id;
          });
          if (liveState.selectedId === eraseHit.id) liveState.selectedId = null;
          renderLiveOverlayScene();
        }
        return;
      }

      var hit = findLiveShapeAtPoint(liveState.shapes, pt.x, pt.y);
      if (hit) {
        pushUndo();
        liveState.selectedId = hit.id;
        liveState.origShape = cloneShapes([hit])[0];
        liveState.mode = 'moving';
        renderLiveOverlayScene();
        return;
      }

      if (liveState.activeTool === 'select') {
        liveState.selectedId = null;
        renderLiveOverlayScene();
        return;
      }

      liveState.selectedId = null;
      pushUndo();

      if (liveState.activeTool === 'arrow') {
        liveState.mode = 'drawing';
        liveState.draftShape = {
          id: 'live-arrow-' + Date.now(),
          type: 'arrow',
          color: liveState.activeColor,
          strokeWidth: 4,
          scale: 1,
          x: pt.x,
          y: pt.y,
          arrowEndX: pt.x,
          arrowEndY: pt.y,
        };
      } else if (
        liveState.activeTool === 'blur' ||
        liveState.activeTool === 'rect' ||
        liveState.activeTool === 'textbox'
      ) {
        liveState.mode = 'drawing';
        liveState.draftShape = {
          id: 'live-' + liveState.activeTool + '-' + Date.now(),
          type: liveState.activeTool,
          color: liveState.activeColor,
          strokeWidth: liveState.activeTool === 'textbox' ? 2.5 : 3,
          scale: 1,
          x: pt.x,
          y: pt.y,
          width: 1,
          height: 1,
        };
        if (liveState.activeTool === 'blur') {
          liveState.draftShape.blurRadius = liveState.activeBlurRadius || 6;
          liveState.draftShape.blurMode = liveState.activeBlurMode || 'gaussian';
        } else if (liveState.activeTool === 'rect') {
          liveState.draftShape.shapeKind = liveState.activeShapeKind || 'rect';
          if (liveState.activeShapeKind === 'line') {
            liveState.draftShape.arrowEndX = pt.x;
            liveState.draftShape.arrowEndY = pt.y;
            liveState.draftShape.lineArrowStart = Boolean(liveState.activeLineArrowStart);
            liveState.draftShape.lineArrowEnd = Boolean(liveState.activeLineArrowEnd);
          } else {
            liveState.draftShape.fillColor = liveState.activeFillColor;
            liveState.draftShape.fillOpacity = liveState.activeFillOpacity;
          }
        } else if (liveState.activeTool === 'textbox') {
          liveState.draftShape.text = '';
          liveState.draftShape.fontSize = 15;
          liveState.draftShape.blocks = [{ id: 'tb-' + Date.now(), kind: 'text', text: '' }];
        }
      } else if (liveState.activeTool === 'pen' || liveState.activeTool === 'highlighter') {
        liveState.mode = 'drawing';
        liveState.draftShape = {
          id: 'live-' + liveState.activeTool + '-' + Date.now(),
          type: liveState.activeTool,
          color:
            liveState.activeTool === 'highlighter'
              ? liveState.activeColor === '#0f172a'
                ? '#eab308'
                : liveState.activeColor
              : liveState.activeColor,
          strokeWidth: liveState.activeTool === 'highlighter' ? 18 : 4,
          scale: 1,
          points: [{ x: pt.x, y: pt.y }],
        };
      } else if (liveState.activeTool === 'pin') {
        var nextNum = 1;
        for (var i = 0; i < liveState.shapes.length; i++) {
          if (liveState.shapes[i].type === 'pin') {
            nextNum = Math.max(nextNum, (liveState.shapes[i].pinNumber || 0) + 1);
          }
        }
        var pin = {
          id: 'live-pin-' + Date.now(),
          type: 'pin',
          color: liveState.activeColor,
          strokeWidth: 3,
          scale: 1,
          x: pt.x,
          y: pt.y,
          radius: 23,
          pinNumber: nextNum,
        };
        liveState.shapes.push(pin);
        liveState.selectedId = pin.id;
        liveState.hoveredId = pin.id;
      }

      renderLiveOverlayScene();
    });

    canvas.addEventListener('pointermove', function (e) {
      if (!liveState) return;
      var pt = getPt(e);

      if (liveState.mode === 'none') {
        if (liveState.activeTool !== 'eraser' && liveState.activeTool !== 'crop') {
          var hit = findLiveShapeAtPoint(liveState.shapes, pt.x, pt.y);
          var nextHover = hit ? hit.id : null;
          if (nextHover !== liveState.hoveredId) {
            liveState.hoveredId = nextHover;
            syncLiveToolbarState();
          }
        } else if (liveState.hoveredId !== null) {
          liveState.hoveredId = null;
          syncLiveToolbarState();
        }
        return;
      }

      var dx = pt.x - liveState.dragStart.x;
      var dy = pt.y - liveState.dragStart.y;

      if (liveState.mode === 'cropping') {
        var cx = Math.min(liveState.dragStart.x, pt.x);
        var cy = Math.min(liveState.dragStart.y, pt.y);
        liveState.draftCrop = {
          x: cx,
          y: cy,
          width: Math.abs(pt.x - liveState.dragStart.x),
          height: Math.abs(pt.y - liveState.dragStart.y),
        };
        renderLiveOverlayScene();
        return;
      }

      if (liveState.mode === 'moving_crop' && liveState.origCrop) {
        var oc = liveState.origCrop;
        liveState.cropRect = {
          x: Math.max(0, Math.min(window.innerWidth - oc.width, oc.x + dx)),
          y: Math.max(0, Math.min(window.innerHeight - oc.height, oc.y + dy)),
          width: oc.width,
          height: oc.height,
        };
        renderLiveOverlayScene();
        return;
      }

      if (liveState.mode === 'erasing') {
        var eraseHit = findLiveShapeAtPoint(liveState.shapes, pt.x, pt.y);
        if (eraseHit) {
          liveState.shapes = liveState.shapes.filter(function (s) {
            return s.id !== eraseHit.id;
          });
          renderLiveOverlayScene();
        }
        return;
      }

      if (liveState.mode === 'drawing' && liveState.draftShape) {
        var ds = liveState.draftShape;
        if (ds.type === 'arrow' || (ds.type === 'rect' && ds.shapeKind === 'line')) {
          ds.arrowEndX = pt.x;
          ds.arrowEndY = pt.y;
          ds.width = Math.abs(pt.x - (ds.x || 0));
          ds.height = Math.abs(pt.y - (ds.y || 0));
        } else if (ds.type === 'blur' || ds.type === 'rect' || ds.type === 'textbox') {
          ds.width = pt.x - (ds.x || 0);
          ds.height = pt.y - (ds.y || 0);
        } else if (ds.type === 'pen' || ds.type === 'highlighter') {
          ds.points.push({ x: pt.x, y: pt.y });
        }
        renderLiveOverlayScene();
        return;
      }

      if (liveState.mode === 'moving' && liveState.selectedId && liveState.origShape) {
        var orig = liveState.origShape;
        for (var i = 0; i < liveState.shapes.length; i++) {
          var sh = liveState.shapes[i];
          if (sh.id !== liveState.selectedId) continue;
          if (sh.type === 'arrow' || (sh.type === 'rect' && sh.shapeKind === 'line')) {
            var oPts =
              sh.type === 'rect'
                ? getRectLineEndpoints(orig)
                : {
                    x1: orig.x || 0,
                    y1: orig.y || 0,
                    x2: typeof orig.arrowEndX === 'number' ? orig.arrowEndX : orig.x || 0,
                    y2: typeof orig.arrowEndY === 'number' ? orig.arrowEndY : orig.y || 0,
                  };
            sh.x = oPts.x1 + dx;
            sh.y = oPts.y1 + dy;
            sh.arrowEndX = oPts.x2 + dx;
            sh.arrowEndY = oPts.y2 + dy;
          } else if (sh.type === 'pin' || sh.type === 'textbox') {
            sh.x = (orig.x || 0) + dx;
            sh.y = (orig.y || 0) + dy;
            if (typeof orig.arrowEndX === 'number' && typeof orig.arrowEndY === 'number') {
              sh.arrowEndX = orig.arrowEndX + dx;
              sh.arrowEndY = orig.arrowEndY + dy;
            }
          } else if (sh.type === 'pen' || sh.type === 'highlighter') {
            sh.points = (orig.points || []).map(function (p) {
              return { x: p.x + dx, y: p.y + dy };
            });
          } else {
            sh.x = (orig.x || 0) + dx;
            sh.y = (orig.y || 0) + dy;
          }
          break;
        }
        renderLiveOverlayScene();
        return;
      }

      if (liveState.mode === 'resizing_se' && liveState.selectedId && liveState.origShape) {
        var rOrig = liveState.origShape;
        for (var rIdx = 0; rIdx < liveState.shapes.length; rIdx++) {
          var rSh = liveState.shapes[rIdx];
          if (rSh.id !== liveState.selectedId) continue;
          if (rSh.type === 'pin') {
            rSh.radius = Math.round(Math.max(11, Math.min(80, (rOrig.radius || 23) + (dx + dy) / 2)));
          } else {
            var minW = rSh.type === 'textbox' ? 100 : 20;
            var minH = rSh.type === 'textbox' ? 40 : 18;
            rSh.width = Math.max(minW, (rOrig.width || 60) + dx);
            rSh.height = Math.max(minH, (rOrig.height || 40) + dy);
          }
          break;
        }
        renderLiveOverlayScene();
        return;
      }

      if (liveState.mode === 'moving_arrow_start' && liveState.selectedId) {
        for (var j = 0; j < liveState.shapes.length; j++) {
          var ms = liveState.shapes[j];
          if (ms.id === liveState.selectedId) {
            if (ms.type === 'rect' && ms.shapeKind === 'line' && typeof ms.arrowEndX !== 'number') {
              var mPts = getRectLineEndpoints(ms);
              ms.arrowEndX = mPts.x2;
              ms.arrowEndY = mPts.y2;
            }
            ms.x = pt.x;
            ms.y = pt.y;
            break;
          }
        }
        renderLiveOverlayScene();
        return;
      }

      if (
        (liveState.mode === 'moving_arrow_end' || liveState.mode === 'pulling_pin_arrow') &&
        liveState.selectedId
      ) {
        for (var k = 0; k < liveState.shapes.length; k++) {
          if (liveState.shapes[k].id === liveState.selectedId) {
            liveState.shapes[k].arrowEndX = pt.x;
            liveState.shapes[k].arrowEndY = pt.y;
            break;
          }
        }
        renderLiveOverlayScene();
      }
    });

    function finishPointer() {
      if (!liveState) return;
      if (liveState.mode === 'cropping' && liveState.draftCrop) {
        if (liveState.draftCrop.width >= 12 && liveState.draftCrop.height >= 12) {
          liveState.cropRect = liveState.draftCrop;
          showLiveToast('Výřez nastaven — stiskněte Ctrl+C, Uložit nebo Otevřít v editoru.', false);
        }
        liveState.draftCrop = null;
      } else if (liveState.mode === 'drawing' && liveState.draftShape) {
        var ds = liveState.draftShape;
        if (ds.type === 'arrow' || (ds.type === 'rect' && ds.shapeKind === 'line')) {
          var ax1 = ds.x || 0;
          var ay1 = ds.y || 0;
          var ax2 = typeof ds.arrowEndX === 'number' ? ds.arrowEndX : ax1;
          var ay2 = typeof ds.arrowEndY === 'number' ? ds.arrowEndY : ay1;
          if (Math.hypot(ax2 - ax1, ay2 - ay1) < 8) {
            if (ds.type === 'rect') {
              ds.x = ax1;
              ds.y = ay1;
              ds.arrowEndX = Math.min(window.innerWidth - 12, ax1 + 96);
              ds.arrowEndY = ay1;
            } else {
              ds.x = Math.max(8, ax1 - 64);
              ds.y = ay1 + 38;
              ds.arrowEndX = ax1;
              ds.arrowEndY = ay1;
            }
          }
          ds.width = Math.abs((ds.arrowEndX || ds.x || 0) - (ds.x || 0));
          ds.height = Math.abs((ds.arrowEndY || ds.y || 0) - (ds.y || 0));
          liveState.shapes.push(ds);
          liveState.selectedId = ds.id;
        } else if (ds.type === 'blur' || ds.type === 'rect' || ds.type === 'textbox') {
          var rawW = ds.width || 0;
          var rawH = ds.height || 0;
          var isQuickTextClick = ds.type === 'textbox' && Math.abs(rawW) < 18 && Math.abs(rawH) < 18;
          if (ds.type !== 'textbox' && Math.abs(rawW) < 8 && Math.abs(rawH) < 8) {
            liveState.draftShape = null;
          } else {
            ds.x = isQuickTextClick ? ds.x : rawW >= 0 ? ds.x : ds.x + rawW;
            ds.y = isQuickTextClick ? ds.y : rawH >= 0 ? ds.y : ds.y + rawH;
            ds.width = isQuickTextClick ? 220 : Math.max(ds.type === 'textbox' ? 110 : 20, Math.abs(rawW));
            ds.height = isQuickTextClick ? 58 : Math.max(ds.type === 'textbox' ? 42 : 18, Math.abs(rawH));
            liveState.shapes.push(ds);
            liveState.selectedId = ds.id;
            liveState.draftShape = null;
            liveState.mode = 'none';
            liveState.origShape = null;
            liveState.origCrop = null;
            renderLiveOverlayScene();
            if (ds.type === 'textbox') {
              openLiveTextEditor(ds.id);
            }
            return;
          }
        } else {
          liveState.shapes.push(ds);
          liveState.selectedId = ds.id;
        }
        liveState.draftShape = null;
      }
      liveState.mode = 'none';
      liveState.origShape = null;
      liveState.origCrop = null;
      renderLiveOverlayScene();
    }

    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);

    renderLiveOverlayScene();
    showLiveToast('Živá vrstva aktivní — kreslete na stránku, táhnutím za úchyt přesunete lištu.', false);
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (
      (msg.type === 'snipmark:save-result' || msg.type === 'SNIPMARK_SAVE_RESULT') &&
      event.source === window
    ) {
      handleHostSaveResult(msg);
      return;
    }

    if (!overlayIframe || event.source !== overlayIframe.contentWindow) return;

    if (msg.type === 'SNIPMARK_READY' && pendingDataUrl) {
      overlayIframe.contentWindow.postMessage(
        {
          type: 'LOAD_SCREENSHOT',
          dataUrl: pendingDataUrl,
          title: document.title || 'Výstřižek stránky',
          shapes: pendingShapes || [],
          saveEnabled: Boolean(config.saveEnabled),
          saveLabel: config.saveLabel || 'Uložit do aplikace',
          pageUrl: window.location.href,
          pageTitle: document.title || '',
        },
        '*'
      );
    } else if (msg.type === 'CLOSE_ANNOTATOR') {
      closeOverlay();
    } else if (msg.type === 'COPY_IMAGE' && msg.dataUrl) {
      fetch(msg.dataUrl)
        .then(function (r) {
          return r.blob();
        })
        .then(function (blob) {
          if (navigator.clipboard && window.ClipboardItem) {
            return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          }
        })
        .catch(function () {});
    } else if (msg.type === 'ANNOTATION_SAVED') {
      window.dispatchEvent(new CustomEvent('snipmark:saved', { detail: msg }));
    } else if (msg.type === 'SNIPMARK_SAVE_REQUEST') {
      dispatchHostSave({
        requestId: msg.requestId,
        imageDataUrl: msg.imageDataUrl,
        mimeType: msg.mimeType || 'image/png',
        width: msg.width,
        height: msg.height,
        note: msg.note,
        capturedAt: msg.capturedAt,
      }).then(function (ack) {
        if (overlayIframe && overlayIframe.contentWindow) {
          overlayIframe.contentWindow.postMessage(
            {
              type: 'SNIPMARK_SAVE_RESULT',
              requestId: msg.requestId || ack.requestId,
              ok: Boolean(ack.ok),
              error: ack.error,
            },
            '*'
          );
        }
      });
    }
  });

  function createFloatingButton() {
    if (config.position === 'custom') return;
    var isCompact = config.size === 'compact';
    var sizeStyles = {
      compact: {
        padding: '0',
        width: '36px',
        height: '36px',
        fontSize: '11px',
        borderRadius: '10px',
        lineHeight: '1',
        livePadding: '0',
        liveWidth: '36px',
        delayPadding: '0 8px',
        delayHeight: '36px',
        delayFontSize: '11px',
        delayRadius: '10px',
      },
      medium: {
        padding: '5px 9px',
        fontSize: '11px',
        borderRadius: '6px',
        lineHeight: '1.2',
        livePadding: '5px 9px',
        delayPadding: '5px 7px',
        delayFontSize: '11px',
        delayRadius: '6px',
      },
      large: {
        padding: '10px 16px',
        fontSize: '13px',
        borderRadius: '10px',
        lineHeight: '1.25',
        livePadding: '10px 14px',
        delayPadding: '10px 10px',
        delayFontSize: '12px',
        delayRadius: '10px',
      },
    };
    var chosenSize = sizeStyles[config.size] || sizeStyles.large;

    var wrap = document.createElement('div');
    wrap.setAttribute('data-snipmark-ignore', 'true');
    wrap.style.position = 'fixed';
    wrap.style.zIndex = '2147483646';
    wrap.style.display = 'inline-flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '6px';
    wrap.style.fontFamily = 'system-ui, -apple-system, sans-serif';

    if (config.position === 'bottom-left') {
      wrap.style.left = '20px';
      wrap.style.bottom = '20px';
    } else if (config.position === 'top-right') {
      wrap.style.right = '20px';
      wrap.style.top = '20px';
    } else {
      wrap.style.right = '20px';
      wrap.style.bottom = '20px';
    }

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-snipmark-ignore', 'true');
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.padding = chosenSize.padding;
    if (chosenSize.width) btn.style.width = chosenSize.width;
    if (chosenSize.height) btn.style.height = chosenSize.height;
    btn.style.borderRadius = chosenSize.borderRadius;
    btn.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    btn.style.fontSize = chosenSize.fontSize;
    btn.style.lineHeight = chosenSize.lineHeight;
    btn.style.fontWeight = '600';
    btn.style.cursor = 'pointer';
    btn.style.boxShadow = '0 8px 24px rgba(15, 23, 42, 0.22)';
    btn.style.transition = 'transform 150ms ease, opacity 150ms ease, background 150ms ease';

    btn.addEventListener('click', function () {
      if (config.launchMode === 'live') {
        window.SnipMark.openLive();
      } else {
        window.SnipMark.open();
      }
    });

    var lBtn = null;
    if (config.launchMode === 'both') {
      lBtn = document.createElement('button');
      lBtn.type = 'button';
      lBtn.setAttribute('data-snipmark-ignore', 'true');
      lBtn.style.display = 'inline-flex';
      lBtn.style.alignItems = 'center';
      lBtn.style.justifyContent = 'center';
      lBtn.style.gap = '6px';
      lBtn.style.padding = chosenSize.livePadding;
      if (chosenSize.liveWidth) lBtn.style.width = chosenSize.liveWidth;
      if (chosenSize.height) lBtn.style.height = chosenSize.height;
      lBtn.style.borderRadius = chosenSize.borderRadius;
      lBtn.style.border = '1px solid rgba(37, 99, 235, 0.45)';
      lBtn.style.background = '#ffffff';
      lBtn.style.color = '#1d4ed8';
      lBtn.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      lBtn.style.fontSize = chosenSize.fontSize;
      lBtn.style.lineHeight = chosenSize.lineHeight;
      lBtn.style.fontWeight = '600';
      lBtn.style.cursor = 'pointer';
      lBtn.style.boxShadow = '0 8px 24px rgba(15, 23, 42, 0.14)';
      lBtn.style.transition = 'transform 150ms ease, opacity 150ms ease, background 150ms ease';
      lBtn.title = config.liveLabel + ' — kreslit anotace přímo na stránce';
      if (isCompact) {
        lBtn.setAttribute('aria-label', config.liveLabel);
        lBtn.innerHTML = LAYERS_SVG;
      } else {
        lBtn.innerHTML = LAYERS_SVG + '<span>' + config.liveLabel + '</span>';
      }
      lBtn.addEventListener('click', function () {
        window.SnipMark.openLive();
      });
    }

    var dBtn = null;
    var menu = null;
    if (config.launchMode !== 'live') {
      dBtn = document.createElement('button');
      dBtn.type = 'button';
      dBtn.setAttribute('data-snipmark-ignore', 'true');
      dBtn.setAttribute('aria-haspopup', 'menu');
      dBtn.setAttribute('aria-expanded', 'false');
      dBtn.style.display = 'inline-flex';
      dBtn.style.alignItems = 'center';
      dBtn.style.justifyContent = 'center';
      dBtn.style.gap = '4px';
      dBtn.style.padding = chosenSize.delayPadding;
      if (chosenSize.delayHeight) dBtn.style.height = chosenSize.delayHeight;
      dBtn.style.borderRadius = chosenSize.delayRadius;
      dBtn.style.border = '1px solid rgba(15,23,42,0.14)';
      dBtn.style.background = '#ffffff';
      dBtn.style.color = '#475569';
      dBtn.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      dBtn.style.fontSize = chosenSize.delayFontSize;
      dBtn.style.lineHeight = chosenSize.lineHeight;
      dBtn.style.fontWeight = '600';
      dBtn.style.cursor = 'pointer';
      dBtn.style.boxShadow = '0 8px 24px rgba(15, 23, 42, 0.14)';
      dBtn.style.transition = 'opacity 150ms ease, border-color 150ms ease';

      menu = document.createElement('div');
      menu.setAttribute('data-snipmark-ignore', 'true');
      menu.setAttribute('role', 'menu');
      menu.style.position = 'absolute';
      menu.style.display = 'none';
      menu.style.minWidth = '156px';
      menu.style.background = '#ffffff';
      menu.style.border = '1px solid #e2e8f0';
      menu.style.borderRadius = '10px';
      menu.style.boxShadow = '0 12px 32px rgba(15, 23, 42, 0.18)';
      menu.style.padding = '4px 0';
      menu.style.zIndex = '2147483647';

      if (config.position === 'top-right') {
        menu.style.top = 'calc(100% + 8px)';
        menu.style.right = '0';
      } else if (config.position === 'bottom-left') {
        menu.style.bottom = 'calc(100% + 8px)';
        menu.style.left = '0';
      } else {
        menu.style.bottom = 'calc(100% + 8px)';
        menu.style.right = '0';
      }

      var menuHeader = document.createElement('div');
      menuHeader.textContent = 'Zpoždění snímku';
      menuHeader.style.padding = '6px 12px';
      menuHeader.style.fontSize = '11px';
      menuHeader.style.fontWeight = '600';
      menuHeader.style.color = '#64748b';
      menuHeader.style.borderBottom = '1px solid #f1f5f9';
      menu.appendChild(menuHeader);

      DELAY_OPTIONS.forEach(function (sec) {
        var item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('data-delay-value', String(sec));
        item.style.width = '100%';
        item.style.display = 'flex';
        item.style.alignItems = 'center';
        item.style.justifyContent = 'space-between';
        item.style.padding = '7px 12px';
        item.style.border = 'none';
        item.style.background = 'transparent';
        item.style.fontSize = '12px';
        item.style.cursor = 'pointer';
        item.style.textAlign = 'left';
        item.style.fontFamily = 'system-ui, -apple-system, sans-serif';
        item.innerHTML =
          '<span>' +
          (sec === 0 ? 'Okamžitě' : 'Za ' + sec + ' sekund') +
          '</span>' +
          '<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;opacity:0.8;">' +
          sec +
          ' s</span>';

        item.addEventListener('click', function (e) {
          e.stopPropagation();
          currentDelay = sec;
          updateDelayButtonLabel();
          renderTriggerButtonState(null);
          closeDelayMenu();
        });
        menu.appendChild(item);
      });

      dBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (activeCancelFn) return;
        isDelayMenuOpen = !isDelayMenuOpen;
        menu.style.display = isDelayMenuOpen ? 'block' : 'none';
        dBtn.setAttribute('aria-expanded', isDelayMenuOpen ? 'true' : 'false');
      });
    }

    if (config.position === 'bottom-left') {
      wrap.appendChild(btn);
      if (lBtn) wrap.appendChild(lBtn);
      if (dBtn) wrap.appendChild(dBtn);
    } else {
      if (dBtn) wrap.appendChild(dBtn);
      if (lBtn) wrap.appendChild(lBtn);
      wrap.appendChild(btn);
    }
    if (menu) wrap.appendChild(menu);

    document.body.appendChild(wrap);
    widgetWrap = wrap;
    floatingBtn = btn;
    liveBtn = lBtn;
    delayBtn = dBtn;
    delayMenu = menu;

    updateDelayButtonLabel();
    renderTriggerButtonState(null);
  }

  document.addEventListener('mousedown', function (e) {
    if (isDelayMenuOpen && widgetWrap && !widgetWrap.contains(e.target)) {
      closeDelayMenu();
    }
  });

  window.SnipMark = {
    open: function (options) {
      if (activeCancelFn) {
        activeCancelFn();
        return;
      }
      if (liveState) {
        closeLiveOverlay();
      }
      var overrideDelay;
      if (typeof options === 'number') {
        overrideDelay = options;
      } else if (options && typeof options === 'object' && typeof options.delay === 'number') {
        overrideDelay = options.delay;
      }
      captureViewport(overrideDelay).then(function (dataUrl) {
        if (dataUrl) openOverlay(dataUrl);
      });
    },
    openLive: function () {
      if (activeCancelFn) {
        activeCancelFn();
      }
      openLiveOverlay();
    },
    closeLive: closeLiveOverlay,
    setDelay: function (seconds) {
      var parsed = parseInt(seconds, 10);
      if (!isNaN(parsed) && parsed >= 0) {
        currentDelay = parsed;
        updateDelayButtonLabel();
        renderTriggerButtonState(null);
      }
    },
    setSaveConfig: function (nextCfg) {
      if (!nextCfg || typeof nextCfg !== 'object') return;
      if (typeof nextCfg.save === 'boolean') {
        config.saveEnabled = nextCfg.save;
      } else if (typeof nextCfg.saveEnabled === 'boolean') {
        config.saveEnabled = nextCfg.saveEnabled;
      }
      if (typeof nextCfg.saveLabel === 'string' && nextCfg.saveLabel.trim()) {
        config.saveLabel = nextCfg.saveLabel.trim();
      }
      if (typeof nextCfg.onSave === 'function' || nextCfg.onSave === null) {
        config.onSave = nextCfg.onSave;
      }
      syncLiveHostSaveUI();
      if (overlayIframe && overlayIframe.contentWindow) {
        overlayIframe.contentWindow.postMessage(
          {
            type: 'SAVE_CONFIG_UPDATED',
            saveEnabled: Boolean(config.saveEnabled),
            saveLabel: config.saveLabel || 'Uložit do aplikace',
          },
          '*'
        );
      }
    },
    cancel: function () {
      if (activeCancelFn) activeCancelFn();
    },
    close: function () {
      closeOverlay();
      closeLiveOverlay();
    },
  };

  function initSnipMark() {
    createFloatingButton();
    if (config.autoOpen === 'live') {
      window.SnipMark.openLive();
    } else if (config.autoOpen === 'editor') {
      window.SnipMark.open();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSnipMark);
  } else {
    initSnipMark();
  }

  window.addEventListener('keydown', function (e) {
    if (liveState) {
      var tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      var isInput = tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !isInput) {
        e.preventDefault();
        exportLiveOverlay('copy');
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !isInput) {
        e.preventDefault();
        if (liveState.history.length > 0) {
          liveState.shapes = liveState.history.pop();
          liveState.selectedId = null;
          renderLiveOverlayScene();
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !isInput && liveState.selectedId) {
        e.preventDefault();
        liveState.history.push(cloneShapes(liveState.shapes));
        if (liveState.editingTextId === liveState.selectedId) {
          closeLiveTextEditor(false);
        }
        liveState.shapes = liveState.shapes.filter(function (s) {
          return s.id !== liveState.selectedId;
        });
        liveState.selectedId = null;
        renderLiveOverlayScene();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (liveState.savePopoverOpen) {
          if (!liveState.isSavingToHost) closeLiveSavePopover();
        } else if (liveState.editingTextId) {
          closeLiveTextEditor(true);
        } else if (liveState.cropRect && liveState.activeTool === 'crop') {
          liveState.cropRect = null;
          renderLiveOverlayScene();
        } else {
          closeLiveOverlay();
        }
        return;
      }
    }

    if (e.key === 'Escape') {
      if (activeCancelFn) {
        e.preventDefault();
        activeCancelFn();
      } else if (isDelayMenuOpen) {
        closeDelayMenu();
      }
      return;
    }
    if (config.shortcut === 'Alt+S' && e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (config.launchMode === 'editor') {
        window.SnipMark.open();
      } else {
        window.SnipMark.openLive();
      }
    }
  });
})();
