// Mobile shell glue injected into index.html: drawer scrim, viewport lock,
// keyboard-aware height, and auto-close on conversation switch.
//
// 1) iOS zooms the page when a focused field computes below 16px; the composer
//    is a contenteditable div, so the fix lives in CSS (16px) plus this script
//    locking the viewport as a second line of defence.
// 2) iOS does not shrink the layout viewport for the on-screen keyboard, so the
//    composer would sit underneath it. visualViewport tracks the keyboard, so
//    its height feeds a CSS variable the shell height reads.
// 3) DSH has no "close the sidebar after picking a conversation"; the drawer
//    would stay open over the chat. A title mutation (which is what a session
//    switch changes) collapses it.
(function () {
  if (window.__dshMobileShell) return;
  window.__dshMobileShell = true;

  // DSH 0.3.0+ ships its own responsive mobile layout (off-canvas drawer with a
  // mask, full-width columns, a touch-sized composer). The legacy hacks below
  // were written for the desktop-only DOM that used to be served at 390px and
  // now collide with it - pinning the grid to "56px …" left an empty gutter and
  // squeezed the page to 334px. In native mode only the extra tabs (workspace
  // files / Qwen) are installed.
  var NATIVE = window.__dshMobileNative === true;

  var scrim = null;
  var narrow = window.matchMedia("(max-width: 820px)");

  function collapseButton() {
    var buttons = document.querySelectorAll("button");
    for (var index = 0; index < buttons.length; index += 1) {
      var label = buttons[index].getAttribute("aria-label") || "";
      if (label.indexOf("收起侧边栏") >= 0 || label.indexOf("Collapse sidebar") >= 0) return buttons[index];
    }
    return null;
  }

  function removeScrim() {
    if (scrim === null) return;
    scrim.remove();
    scrim = null;
  }

  function addScrim() {
    if (scrim !== null) return;
    scrim = document.createElement("div");
    scrim.setAttribute("data-dsh-mobile-scrim", "");
    scrim.style.cssText = "position:fixed;inset:0;z-index:35;background:rgba(0,0,0,0.45);-webkit-tap-highlight-color:transparent;";
    scrim.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      collapseDrawer();
    });
    document.body.appendChild(scrim);
  }

  function collapseDrawer() {
    var button = collapseButton();
    if (button !== null) button.click();
    removeScrim();
  }

  // ── zoom lock (every DSH version) ──────────────────────────────────────
  // The native rc.5 viewport meta is just "width=device-width, initial-scale=1",
  // so pinch / double-tap zoom came back. Restore the lock the legacy CSS+script
  // provided: pin the viewport meta, and on iOS (which has ignored
  // user-scalable=no since iOS 10) cancel the pinch gesture itself.
  var viewportMeta = document.querySelector('meta[name="viewport"]');
  if (viewportMeta !== null) {
    viewportMeta.setAttribute(
      "content",
      "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover",
    );
  }
  document.addEventListener("gesturestart", function (event) {
    event.preventDefault();
  }, { passive: false });
  // (double-tap zoom is handled in CSS: touch-action: manipulation)

  // ── legacy mobile fixes (skipped on DSH 0.3.0+, which has its own) ─────
  if (!NATIVE) {
  // ── keyboard-aware inset ───────────────────────────────────────────────
  // iOS reports the keyboard only through visualViewport, and it reports
  // intermediate values while the keyboard animates. Shrinking the shell to
  // that value collapsed the whole layout into a sliver, so the shell keeps its
  // height and the conversation column is shifted up by a clamped inset:
  //   inset = layoutHeight - visualViewport.height, accepted only when it looks
  //   like a keyboard (80px .. 55% of the screen) and re-sampled for ~1.2s
  //   after focus, because iOS sometimes fires resize only at the animation
  //   start.
  var root = document.documentElement;
  var settleTimer = null;

  function syncKeyboardInset() {
    var vv = window.visualViewport;
    var layout = window.innerHeight;
    if (vv === undefined || vv === null || layout <= 0) {
      root.style.setProperty("--dsh-keyboard-inset", "0px");
      return;
    }
    var inset = Math.round(layout - vv.height);
    var plausible = inset > 80 && inset < layout * 0.55;
    root.style.setProperty("--dsh-keyboard-inset", plausible ? inset + "px" : "0px");
  }

  function settleInset() {
    var ticks = 0;
    window.clearInterval(settleTimer);
    syncKeyboardInset();
    settleTimer = window.setInterval(function () {
      syncKeyboardInset();
      ticks += 1;
      if (ticks > 12) window.clearInterval(settleTimer);
    }, 100);
  }

  if (window.visualViewport !== undefined && window.visualViewport !== null) {
    window.visualViewport.addEventListener("resize", syncKeyboardInset);
    window.visualViewport.addEventListener("scroll", syncKeyboardInset);
  }
  window.addEventListener("orientationchange", settleInset);
  window.addEventListener("resize", syncKeyboardInset);
  document.addEventListener("focusin", settleInset, true);
  document.addEventListener("focusout", function () {
    window.setTimeout(syncKeyboardInset, 250);
  }, true);
  syncKeyboardInset();

  // ── rotation hygiene ──────────────────────────────────────────────────
  // iOS can come back from a rotation with a stale visual-viewport scale or
  // offset: the layout looks right but taps land where the *scaled* layout was
  // ("UI and buttons are misaligned"). Rewriting the viewport meta forces
  // WebKit to recompute the scale, and scrolling to the origin drops any
  // leftover offset. Also clears a keyboard inset that outlived the keyboard.
  function resetViewportAfterRotation() {
    root.style.setProperty("--dsh-keyboard-inset", "0px");
    var viewport = window.visualViewport;
    var zoomed =
      viewport !== undefined && viewport !== null &&
      (Math.abs((viewport.scale === undefined ? 1 : viewport.scale) - 1) > 0.01 ||
        Math.abs(viewport.offsetTop) > 1 ||
        Math.abs(viewport.offsetLeft) > 1);
    if (Math.abs(window.scrollY) > 1 || Math.abs(window.scrollX) > 1) window.scrollTo(0, 0);
    if (!zoomed) return;
    var meta = document.querySelector('meta[name="viewport"]');
    if (meta === null) return;
    // Two different strings, so WebKit must re-evaluate instead of ignoring a
    // duplicate assignment.
    meta.setAttribute("content", "width=device-width, initial-scale=1, user-scalable=no");
    meta.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover");
    window.scrollTo(0, 0);
  }

  window.addEventListener("orientationchange", function () {
    window.setTimeout(resetViewportAfterRotation, 120);
    window.setTimeout(resetViewportAfterRotation, 450);
    window.setTimeout(resetViewportAfterRotation, 1000);
  });

  // A resize that arrives without an orientationchange (address-bar show/hide,
  // split view, iPad multitasking) can also leave a stale scale behind.
  var rotationTimer = null;
  window.addEventListener("resize", function () {
    window.clearTimeout(rotationTimer);
    rotationTimer = window.setTimeout(resetViewportAfterRotation, 300);
  });
  } // !NATIVE

  // ── no autofocus when a conversation opens ─────────────────────────────
  // Kept on every DSH version: rc.5 still focuses the composer when a session
  // mounts (the hero screen too), which pops the phone keyboard over the
  // conversation the user just asked to read. The selector is structural
  // ([data-composer-card]), so it survived the DOM update.
  // DSH focuses the composer whenever a session view mounts, which pops the
  // keyboard over the conversation the user just asked to read (and on iOS can
  // drag the whole layout around). Keep focus only when the tap came from
  // inside the composer; anything programmatic is dropped immediately, in the
  // same task as focusin, so the keyboard never starts to appear.
  // A short retry loop catches shells that re-assert focus right after mount.
  var composerTapAt = 0;
  var stats = window.__dshMobileStats = window.__dshMobileStats || { blurred: 0, allowed: 0 };
  document.addEventListener("pointerdown", function (event) {
    var target = event.target;
    if (target instanceof Element && target.closest("[data-composer-card]") !== null) composerTapAt = Date.now();
  }, true);

  function isComposerEditor(node) {
    if (!(node instanceof Element)) return false;
    var editable =
      node.getAttribute("contenteditable") === "true" || node.tagName === "TEXTAREA" || node.tagName === "INPUT";
    return editable && node.closest("[data-composer-card]") !== null;
  }

  function dropAutofocus() {
    var active = document.activeElement;
    if (!isComposerEditor(active)) return;
    if (Date.now() - composerTapAt < 800) return;
    active.blur();
    stats.blurred += 1;
  }

  document.addEventListener("focusin", function (event) {
    if (!narrow.matches) return;
    if (!isComposerEditor(event.target)) return;
    if (Date.now() - composerTapAt < 800) {
      stats.allowed += 1;
      return;
    }
    // Drop now (keeps the iOS keyboard from starting) and again on the next
    // frames in case the mount effect re-focuses.
    dropAutofocus();
    var tries = 0;
    var retry = window.setInterval(function () {
      dropAutofocus();
      tries += 1;
      if (tries > 20) window.clearInterval(retry);
    }, 100);
  }, true);

  // ── workspace files as a third conversation tab ─────────────────────────
  // The chat area has a tab strip (对话 / 轨迹). We append a sibling tab that
  // shows the file browser in an iframe over the conversation body, so switching
  // tabs feels in-app instead of leaving the SPA.
  var FILES_LABEL = "工作区文件";
  var filesActive = false;
  var filesPanel = null;
  var savedActiveTab = null;
  var customActiveClass = null;

  function findTablist() {
    return document.querySelector('[role="tablist"][data-conversation-tabs]');
  }

  function tablistTabs(tablist) {
    return Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
  }

  function nativeTabs(tablist) {
    return tablistTabs(tablist).filter(function (tab) {
      return tab.getAttribute("data-dsh-files-tab") === null && tab.getAttribute("data-dsh-qwen-tab") === null;
    });
  }

  /** The class DSH uses to mark the selected tab (hash-suffixed, so read it). */
  function activeClassOf(tablist) {
    var tabs = nativeTabs(tablist);
    var on = tabs.filter(function (tab) { return tab.getAttribute("aria-selected") === "true"; })[0];
    var off = tabs.filter(function (tab) { return tab.getAttribute("aria-selected") !== "true"; })[0];
    if (!on) return null;
    if (off) {
      for (var index = 0; index < on.classList.length; index += 1) {
        if (!off.classList.contains(on.classList[index])) return on.classList[index];
      }
      return null;
    }
    // Only one native tab exists in some sessions; its active class is the
    // hash-suffixed one whose name says it marks the selected tab.
    for (var marker = 0; marker < on.classList.length; marker += 1) {
      if (/(active|selected|current)/i.test(on.classList[marker])) return on.classList[marker];
    }
    return null;
  }

  /** Remove the selected-tab class from a custom tab. */
  function clearCustomActive(tab) {
    if (tab === null) return;
    for (var index = tab.classList.length - 1; index >= 0; index -= 1) {
      if (/(active|selected|current)/i.test(tab.classList[index])) tab.classList.remove(tab.classList[index]);
    }
  }

  /** Remove the selected-tab class inherited from a cloned native tab. */
  function stripInheritedActive(tab) {
    var inherited = null;
    for (var index = tab.classList.length - 1; index >= 0; index -= 1) {
      if (/(active|selected|current)/i.test(tab.classList[index])) {
        inherited = tab.classList[index];
        tab.classList.remove(tab.classList[index]);
      }
    }
    if (inherited !== null && customActiveClass === null) customActiveClass = inherited;
    return inherited;
  }

  function ensureFilesTab() {
    var tablist = findTablist();
    if (tablist === null) return null;
    var existing = tablist.querySelector("[data-dsh-files-tab]");
    if (existing !== null) return existing;
    var sample = nativeTabs(tablist).filter(function (tab) {
      return tab.getAttribute("aria-selected") !== "true";
    })[0] || nativeTabs(tablist)[0];
    if (sample === undefined) return null;
    var tab = sample.cloneNode(true);
    stripInheritedActive(tab);
    tab.setAttribute("data-dsh-files-tab", "");
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", filesActive ? "true" : "false");
    tab.removeAttribute("aria-controls");
    tab.textContent = FILES_LABEL;
    if (filesActive && customActiveClass !== null) tab.classList.add(customActiveClass);
    tab.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      deactivateQwen();
      activateFiles();
    });
    tablist.appendChild(tab);
    return tab;
  }

  /** The session the GUI is showing (persisted by DSH in localStorage). */
  function currentSessionId() {
    try {
      var raw = window.localStorage.getItem("dsh.sessions.current");
      if (!raw) return "";
      var parsed = JSON.parse(raw);
      return typeof parsed.sessionId === "string" ? parsed.sessionId : "";
    } catch (error) {
      return "";
    }
  }

  /** Page URL for the open session; the server defaults to that workspace. */
  function filesPageUrl() {
    var session = currentSessionId();
    return "/api/workspace-files" + (session === "" ? "" : "?session=" + encodeURIComponent(session));
  }

  function showFilesPanel() {
    var content = document.querySelector("[data-conversation-content]");
    var root = content === null ? null : content.parentElement;
    if (root === null) return;
    if (filesPanel !== null && !filesPanel.isConnected) filesPanel = null;
    if (filesPanel === null) {
      filesPanel = document.createElement("div");
      filesPanel.setAttribute("data-dsh-files-panel", "");
      filesPanel.style.cssText = "position:absolute;left:0;right:0;bottom:0;z-index:25;background:#16181c;";
      var frame = document.createElement("iframe");
      frame.title = FILES_LABEL;
      frame.style.cssText = "border:0;width:100%;height:100%;display:block;background:#16181c;";
      filesPanel.appendChild(frame);
    }
    // Follow the session the user switched to; leave in-frame navigation alone.
    var iframe = filesPanel.firstElementChild;
    if (iframe !== null) {
      var session = currentSessionId();
      if (iframe.getAttribute("data-dsh-session") !== session || iframe.getAttribute("src") === null) {
        iframe.setAttribute("data-dsh-session", session);
        iframe.src = filesPageUrl();
      }
    }
    if (filesPanel.parentElement !== root) root.appendChild(filesPanel);
    var header = root.querySelector("header");
    filesPanel.style.top = String(Math.round(header === null ? 76 : header.getBoundingClientRect().height)) + "px";
    // Match the app background so the iframe edge does not show a theme seam.
    var background = window.getComputedStyle(document.body).backgroundColor;
    if (background && background !== "rgba(0, 0, 0, 0)") {
      filesPanel.style.background = background;
      var frame = filesPanel.firstElementChild;
      if (frame !== null) frame.style.background = background;
    }
  }

  function hideFilesPanel() {
    if (filesPanel === null) return;
    filesPanel.remove();
    filesPanel = null;
  }

  function activateFiles() {
    if (qwenActive) deactivateQwen();
    filesActive = true;
    var tablist = findTablist();
    if (tablist !== null) {
      var activeClass = activeClassOf(tablist);
      if (activeClass !== null) customActiveClass = activeClass;
      var current = nativeTabs(tablist).filter(function (tab) {
        return tab.getAttribute("aria-selected") === "true";
      })[0];
      if (current !== undefined) {
        if (customActiveClass !== null) current.classList.remove(customActiveClass);
        current.setAttribute("aria-selected", "false");
        savedActiveTab = { tab: current, cls: customActiveClass };
      }
      var mine = ensureFilesTab();
      if (mine !== null) {
        clearCustomActive(mine);
        mine.setAttribute("aria-selected", "true");
        if (customActiveClass !== null) mine.classList.add(customActiveClass);
      }
      var qtab = tablist.querySelector("[data-dsh-qwen-tab]");
      if (qtab !== null && !qwenActive) clearCustomActive(qtab);
    }
    showFilesPanel();
  }

  function deactivateFiles() {
    if (!filesActive && filesPanel === null) return;
    filesActive = false;
    hideFilesPanel();
    var tablist = findTablist();
    var mine = tablist === null ? null : tablist.querySelector("[data-dsh-files-tab]");
    if (mine !== null) {
      mine.setAttribute("aria-selected", "false");
      clearCustomActive(mine);
    }
    if (savedActiveTab !== null) {
      savedActiveTab.tab.setAttribute("aria-selected", "true");
      if (savedActiveTab.cls !== null) savedActiveTab.tab.classList.add(savedActiveTab.cls);
      savedActiveTab = null;
    }
  }

  // Clicking one of DSH's own tabs leaves the custom views.
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-dsh-files-tab]") !== null) return;
    if (target.closest("[data-dsh-qwen-tab]") !== null) return;
    if (target.closest('[role="tablist"][data-conversation-tabs]') !== null) {
      // Let DSH's own handler run first, then drop our panels.
      window.setTimeout(function () {
        deactivateFiles();
        deactivateQwen();
      }, 0);
    }
  }, true);

  // Tab strips and conversation bodies are re-created on session switches, so a
  // slow tick keeps both custom tabs present and re-attaches their panels when
  // React replaced the node they hung on.
  window.setInterval(function () {
    try {
      ensureFilesTab();
      if (filesActive) showFilesPanel();
      ensureQwenTab();
      if (qwenActive) {
        showQwenPanel();
        var now = Date.now();
        if (now - qwenLastRefresh > 1500) refreshQwenStatus();
        if (qwenState.state === "running" && now - qwenLastStatsRefresh > 1500) refreshQwenStats();
      }
    } catch (error) {
      if (window.console) window.console.warn("dsh-mobile-shell: tabs", error);
    }
  }, 700);

  // ── local Qwen service tab ──────────────────────────────────────────────
  // The host halves expose /api/qwen-service.{status,start,stop} and
  // /api/qwen-service.stats (lib/qwen-service.js and lib/qwen-stats.js).
  var QWEN_LABEL = "Qwen";
  var qwenActive = false;
  var qwenPanel = null;
  var savedActiveTabQ = null;
  var qwenState = { state: "unknown", ok: false };
  var qwenBusy = false;
  var qwenRefreshing = false;
  var qwenLastRefresh = 0;
  var qwenFirstCheck = false;
  var qwenStats = null;
  var qwenStatsRefreshing = false;
  var qwenLastStatsRefresh = 0;

  function qwenStateColor(state) {
    if (state === "running") return "#22c55e";
    if (state === "starting" || state === "stopping") return "#f59e0b";
    if (state === "error") return "#ef4444";
    return "#94a3b8";
  }

  function updateQwenTabDot() {
    var dots = document.querySelectorAll("[data-dsh-qwen-tab] [data-dsh-qwen-dot]");
    for (var index = 0; index < dots.length; index += 1) {
      dots[index].style.background = qwenStateColor(qwenState.state);
    }
  }

  function ensureQwenTab() {
    var tablist = findTablist();
    if (tablist === null) return null;
    var existing = tablist.querySelector("[data-dsh-qwen-tab]");
    if (existing !== null) return existing;
    var sample = nativeTabs(tablist).filter(function (tab) {
      return tab.getAttribute("aria-selected") !== "true";
    })[0] || nativeTabs(tablist)[0];
    if (sample === undefined) return null;
    var tab = sample.cloneNode(true);
    stripInheritedActive(tab);
    tab.setAttribute("data-dsh-qwen-tab", "");
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", qwenActive ? "true" : "false");
    tab.removeAttribute("aria-controls");
    tab.textContent = QWEN_LABEL;
    var dot = document.createElement("span");
    dot.setAttribute("data-dsh-qwen-dot", "");
    dot.setAttribute("aria-hidden", "true");
    dot.style.cssText = "display:inline-block;width:7px;height:7px;border-radius:50%;margin-left:5px;vertical-align:middle;background:" + qwenStateColor(qwenState.state) + ";";
    tab.appendChild(dot);
    if (qwenActive && customActiveClass !== null) tab.classList.add(customActiveClass);
    tab.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      deactivateFiles();
      activateQwen();
    });
    tablist.appendChild(tab);
    if (!qwenFirstCheck) {
      qwenFirstCheck = true;
      window.setTimeout(refreshQwenStatus, 0);
    }
    return tab;
  }

  function createQwenPanel() {
    var panel = document.createElement("div");
    panel.setAttribute("data-dsh-qwen-panel", "");
    panel.innerHTML =
      '<div class="dsh-qwen-card" data-dsh-qwen-card>' +
        '<div class="dsh-qwen-head">' +
          '<div>' +
            '<div class="dsh-qwen-title">Qwen4 本地模型服务</div>' +
            '<div class="dsh-qwen-sub">Basalt · Qwen4-35B-A3B · STQ 3.000bpw</div>' +
          '</div>' +
          '<span class="dsh-qwen-badge" data-dsh-qwen-badge data-state="unknown">检查中</span>' +
        '</div>' +
        '<div class="dsh-qwen-status">' +
          '<span class="dsh-qwen-status-dot" data-dsh-qwen-status-dot></span>' +
          '<span data-dsh-qwen-status-text>正在检查服务状态…</span>' +
        '</div>' +
        '<button type="button" class="dsh-qwen-toggle" data-dsh-qwen-toggle role="switch" aria-checked="false">' +
          '<span class="dsh-qwen-switch" aria-hidden="true"><span class="dsh-qwen-knob"></span></span>' +
          '<span data-dsh-qwen-toggle-text>启动服务</span>' +
        '</button>' +
        '<div class="dsh-qwen-error" data-dsh-qwen-error hidden></div>' +
        '<div class="dsh-qwen-stats" data-dsh-qwen-stats>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">并发</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="concurrency">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="concurrency">—</div>' +
          '</div>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">吞吐</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="throughput">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="throughput">—</div>' +
          '</div>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">显存</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="vram">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="vram">—</div>' +
          '</div>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">内存</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="ram">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="ram">—</div>' +
          '</div>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">请求</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="requests">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="requests">—</div>' +
          '</div>' +
          '<div class="dsh-qwen-stat">' +
            '<div class="dsh-qwen-stat-label">KV 运行</div>' +
            '<div class="dsh-qwen-stat-value" data-dsh-qwen-value="kv">—</div>' +
            '<div class="dsh-qwen-stat-sub" data-dsh-qwen-sub="kv">—</div>' +
          '</div>' +
        '</div>' +
        '<div data-dsh-qwen-details hidden>' +
          '<div class="dsh-qwen-section">' +
            '<div class="dsh-qwen-section-title">槽位</div>' +
            '<div class="dsh-qwen-slots" data-dsh-qwen-slots></div>' +
          '</div>' +
          '<div class="dsh-qwen-section">' +
            '<div class="dsh-qwen-section-title">最近请求</div>' +
            '<div class="dsh-qwen-grid" data-dsh-qwen-last></div>' +
          '</div>' +
          '<div class="dsh-qwen-section">' +
            '<div class="dsh-qwen-section-title">引擎</div>' +
            '<div class="dsh-qwen-grid" data-dsh-qwen-engine></div>' +
          '</div>' +
          '<div class="dsh-qwen-section">' +
            '<div class="dsh-qwen-section-title">累计 / 最佳</div>' +
            '<div class="dsh-qwen-grid" data-dsh-qwen-totals></div>' +
          '</div>' +
          '<div class="dsh-qwen-footer" data-dsh-qwen-footer></div>' +
        '</div>' +
        '<div class="dsh-qwen-hint">启动约需 20 秒；停止会释放约 15GB 显存与 15GB 内存。</div>' +
      '</div>';
    var toggle = panel.querySelector("[data-dsh-qwen-toggle]");
    if (toggle !== null) toggle.addEventListener("click", toggleQwen);
    return panel;
  }

  function showQwenPanel() {
    var content = document.querySelector("[data-conversation-content]");
    var root = content === null ? null : content.parentElement;
    if (root === null) return;
    if (qwenPanel !== null && !qwenPanel.isConnected) qwenPanel = null;
    if (qwenPanel === null) qwenPanel = createQwenPanel();
    if (qwenPanel.parentElement !== root) root.appendChild(qwenPanel);
    var header = root.querySelector("header");
    qwenPanel.style.top = String(Math.round(header === null ? 76 : header.getBoundingClientRect().height)) + "px";
    var background = window.getComputedStyle(document.body).backgroundColor;
    if (background && background !== "rgba(0, 0, 0, 0)") qwenPanel.style.background = background;
    renderQwenPanel();
  }

  function hideQwenPanel() {
    if (qwenPanel === null) return;
    qwenPanel.remove();
    qwenPanel = null;
  }

  function qwenIsNumber(value) {
    return typeof value === "number" && isFinite(value);
  }

  function qwenFormatInt(value) {
    return qwenIsNumber(value) ? Math.round(value).toLocaleString() : "—";
  }

  function qwenFormatDecimal(value, digits) {
    return qwenIsNumber(value) ? Number(value).toFixed(digits) : "—";
  }

  function qwenFormatUnit(value, unit, digits) {
    return qwenIsNumber(value) ? Number(value).toFixed(digits) + unit : "—";
  }

  function qwenFormatRate(value) {
    if (!qwenIsNumber(value)) return "—";
    if (Math.abs(value) >= 1000) return (value / 1000).toFixed(1) + "k tok/s";
    return value.toFixed(1) + " tok/s";
  }

  function qwenFormatMibAsGib(value) {
    return qwenIsNumber(value) ? (value / 1024).toFixed(1) : "—";
  }

  function qwenFormatBytes(value) {
    if (!qwenIsNumber(value)) return "—";
    if (value >= 1073741824) return (value / 1073741824).toFixed(2) + " GiB";
    if (value >= 1048576) return (value / 1048576).toFixed(1) + " MiB";
    return (value / 1024).toFixed(0) + " KiB";
  }

  function qwenFormatCompact(value) {
    if (!qwenIsNumber(value)) return "—";
    if (value >= 1e9) return (value / 1e9).toFixed(2) + "B";
    if (value >= 1e6) return (value / 1e6).toFixed(2) + "M";
    if (value >= 1e3) return (value / 1e3).toFixed(1) + "k";
    return String(Math.round(value));
  }

  function qwenFormatUptime(seconds) {
    if (!qwenIsNumber(seconds)) return "—";
    var total = Math.max(0, Math.floor(seconds));
    var minutes = Math.floor(total / 60);
    var secondsPart = total % 60;
    if (minutes < 1) return secondsPart + "秒";
    if (minutes < 60) return minutes + "分 " + secondsPart + "秒";
    var hours = Math.floor(minutes / 60);
    var minutesPart = minutes % 60;
    if (hours < 24) return hours + "时 " + minutesPart + "分";
    return Math.floor(hours / 24) + "天 " + (hours % 24) + "时";
  }

  function qwenFormatMsAsUptime(value) {
    return qwenIsNumber(value) ? qwenFormatUptime(value / 1000) : "—";
  }

  function qwenFormatPercentRatio(value) {
    return qwenIsNumber(value) ? (value * 100).toFixed(1) + "%" : "—";
  }

  function qwenContextLabel(tokens) {
    return qwenIsNumber(tokens) ? Math.round(tokens / 1024) + "K" : "—";
  }

  function qwenSlotLabel(value) {
    return qwenIsNumber(value) ? "#" + Math.round(value) : "—";
  }

  function qwenSlotState(state) {
    var labels = {
      idle: "空闲",
      reading: "读取",
      prefill: "预填充",
      decoding: "解码",
      generating: "解码",
      waiting: "等待",
      queued: "排队",
      preempted: "抢占",
      cancelled: "取消"
    };
    return labels[state] || state || "—";
  }

  function qwenSetText(selector, value) {
    if (qwenPanel === null) return;
    var node = qwenPanel.querySelector(selector);
    if (node !== null) node.textContent = value;
  }

  function qwenSetTile(key, value, sub) {
    qwenSetText('[data-dsh-qwen-value="' + key + '"]', value);
    qwenSetText('[data-dsh-qwen-sub="' + key + '"]', sub);
  }

  function qwenRenderEmpty(containerSelector, text) {
    if (qwenPanel === null) return;
    var container = qwenPanel.querySelector(containerSelector);
    if (container === null) return;
    container.textContent = "";
    var empty = document.createElement("div");
    empty.className = "dsh-qwen-empty";
    empty.textContent = text;
    container.appendChild(empty);
  }

  function qwenRenderMetrics(containerSelector, rows) {
    if (qwenPanel === null) return;
    var container = qwenPanel.querySelector(containerSelector);
    if (container === null) return;
    container.textContent = "";
    var fragment = document.createDocumentFragment();
    for (var index = 0; index < rows.length; index += 1) {
      var cell = document.createElement("div");
      cell.className = "dsh-qwen-metric";
      var label = document.createElement("div");
      label.className = "dsh-qwen-metric-label";
      label.textContent = rows[index][0] === null || rows[index][0] === undefined ? "" : String(rows[index][0]);
      var value = document.createElement("div");
      value.className = "dsh-qwen-metric-value";
      value.textContent = rows[index][1] === null || rows[index][1] === undefined ? "—" : String(rows[index][1]);
      value.title = value.textContent;
      cell.appendChild(label);
      cell.appendChild(value);
      fragment.appendChild(cell);
    }
    container.appendChild(fragment);
  }

  function qwenRenderSlots(slots) {
    if (qwenPanel === null) return;
    var container = qwenPanel.querySelector("[data-dsh-qwen-slots]");
    if (container === null) return;
    if (!Array.isArray(slots) || slots.length === 0) {
      qwenRenderEmpty("[data-dsh-qwen-slots]", "暂无槽位数据");
      return;
    }
    container.textContent = "";
    var fragment = document.createDocumentFragment();
    for (var index = 0; index < slots.length; index += 1) {
      var slot = slots[index] || {};
      var row = document.createElement("div");
      row.className = "dsh-qwen-slot";
      row.setAttribute("data-active", slot.processing === true ? "true" : "false");
      row.setAttribute("data-state", slot.state || "unknown");

      var line = document.createElement("div");
      line.className = "dsh-qwen-slot-line";
      var id = document.createElement("span");
      id.className = "dsh-qwen-slot-id";
      id.textContent = qwenSlotLabel(slot.id);
      var state = document.createElement("span");
      state.className = "dsh-qwen-slot-state";
      state.textContent = qwenSlotState(slot.state);
      line.appendChild(id);
      line.appendChild(state);
      if (qwenIsNumber(slot.tok_s) && slot.tok_s > 0) {
        var rate = document.createElement("span");
        rate.className = "dsh-qwen-slot-rate";
        rate.textContent = qwenFormatRate(slot.tok_s);
        line.appendChild(rate);
      }

      var meta = document.createElement("div");
      meta.className = "dsh-qwen-slot-meta";
      var parts = [];
      if (slot.processing === true) {
        if (qwenIsNumber(slot.prompt_tokens) && slot.prompt_tokens > 0) parts.push("提示 " + qwenFormatInt(slot.prompt_tokens));
        if (qwenIsNumber(slot.generated)) parts.push("生成 " + qwenFormatInt(slot.generated));
        if (qwenIsNumber(slot.ctx_used)) parts.push("KV " + qwenFormatInt(slot.ctx_used));
      } else if (qwenIsNumber(slot.ctx_used) && slot.ctx_used > 0) {
        parts.push("KV 缓存 " + qwenFormatInt(slot.ctx_used));
      } else {
        parts.push("无缓存");
      }
      meta.textContent = parts.join(" · ");

      row.appendChild(line);
      row.appendChild(meta);
      fragment.appendChild(row);
    }
    container.appendChild(fragment);
  }

  function qwenRenderStats() {
    if (qwenPanel === null) return;
    var stats = qwenState.state === "running" && qwenStats !== null && qwenStats.available === true ? qwenStats : null;
    var details = qwenPanel.querySelector("[data-dsh-qwen-details]");
    if (details !== null) details.hidden = stats === null;
    if (stats === null) {
      var placeholders = ["concurrency", "throughput", "vram", "ram", "requests", "kv"];
      for (var placeholderIndex = 0; placeholderIndex < placeholders.length; placeholderIndex += 1) {
        qwenSetTile(placeholders[placeholderIndex], "—", "—");
      }
      return;
    }

    var concurrency = stats.concurrency || {};
    var throughput = stats.throughput || {};
    var gpu = stats.gpu || {};
    var ram = stats.ram || {};
    var cpu = stats.cpu || {};
    var system = stats.system || {};
    var kv = stats.kv || {};
    var engine = stats.engine || {};
    var totals = stats.totals || {};
    var best = stats.best || {};
    var conversation = stats.conversation || {};

    qwenSetTile(
      "concurrency",
      qwenFormatInt(concurrency.running) + " / " + qwenFormatInt(concurrency.serving),
      "排队 " + qwenFormatInt(concurrency.queued) + " · 抢占 " + qwenFormatInt(concurrency.preempted),
    );

    var prefillRate = qwenIsNumber(throughput.last_prefill_tps) ? throughput.last_prefill_tps : throughput.prefill_tps;
    qwenSetTile("throughput", qwenFormatRate(throughput.decode_tps), "最近预填充 " + qwenFormatRate(prefillRate));

    var vramValue = qwenIsNumber(gpu.used_mib) && qwenIsNumber(gpu.total_mib)
      ? qwenFormatMibAsGib(gpu.used_mib) + " / " + qwenFormatMibAsGib(gpu.total_mib) + " GiB"
      : "—";
    var gpuSubParts = [];
    if (qwenIsNumber(gpu.util_pct)) gpuSubParts.push("GPU " + qwenFormatInt(gpu.util_pct) + "%");
    if (qwenIsNumber(gpu.temp_c)) gpuSubParts.push(Math.round(gpu.temp_c) + "°C");
    if (qwenIsNumber(gpu.power_w)) gpuSubParts.push(Math.round(gpu.power_w) + "W");
    qwenSetTile("vram", vramValue, gpuSubParts.length > 0 ? gpuSubParts.join(" · ") : "GPU —");

    var ramValue = qwenIsNumber(ram.used_gib) && qwenIsNumber(ram.total_gib)
      ? qwenFormatDecimal(ram.used_gib, 1) + " / " + qwenFormatDecimal(ram.total_gib, 1) + " GiB"
      : "—";
    var ramSubParts = [];
    if (qwenIsNumber(cpu.util_pct)) ramSubParts.push("CPU " + qwenFormatDecimal(cpu.util_pct, 1) + "%");
    if (qwenIsNumber(system.ram_experts_mib)) ramSubParts.push("专家 " + qwenFormatMibAsGib(system.ram_experts_mib) + " GiB");
    qwenSetTile("ram", ramValue, ramSubParts.length > 0 ? ramSubParts.join(" · ") : "—");

    var requestTotal = qwenIsNumber(system.total_requests) ? system.total_requests : totals.requests;
    qwenSetTile(
      "requests",
      qwenFormatInt(requestTotal),
      "运行 " + qwenFormatUptime(stats.uptime_s) + " · 在途 " + qwenFormatInt(system.in_flight),
    );

    var kvValue = qwenIsNumber(kv.used_tokens) && qwenIsNumber(kv.capacity_tokens)
      ? qwenFormatCompact(kv.used_tokens) + " / " + qwenFormatCompact(kv.capacity_tokens)
      : "—";
    qwenSetTile(
      "kv",
      kvValue,
      "运行中 · " + (kv.type || "—") + " · 每槽 " + qwenContextLabel(kv.native_context),
    );

    qwenRenderSlots(stats.slots);

    var last = stats.last || {};
    var hasLast = (last.id !== null && last.id !== undefined) || qwenIsNumber(last.duration_s) || qwenIsNumber(last.output_tokens);
    if (!hasLast) {
      qwenRenderEmpty("[data-dsh-qwen-last]", "暂无已完成的请求");
    } else {
      qwenRenderMetrics("[data-dsh-qwen-last]", [
        ["请求", (last.id || "—") + (last.finish ? " · " + last.finish : "")],
        ["槽位", qwenSlotLabel(last.slot)],
        ["提示", qwenFormatInt(last.prompt_tokens) + " tokens"],
        ["缓存", qwenFormatInt(last.cached_tokens) + " tokens"],
        ["预填充", qwenFormatRate(last.prefill_tps)],
        ["预填充耗时", qwenFormatUnit(last.prefill_ms, " ms", 0)],
        ["解码", qwenFormatRate(last.decode_tps)],
        ["输出", qwenFormatInt(last.output_tokens) + " tokens"],
        ["TTFT", qwenFormatUnit(last.ttft_s, " s", 2)],
        ["耗时", qwenFormatUnit(last.duration_s, " s", 1)],
        ["草稿", qwenFormatInt(last.drafts_accepted) + " / " + qwenFormatInt(last.drafts_offered)],
        ["命中率", qwenFormatPercentRatio(last.hit_rate)],
      ]);
    }

    qwenRenderMetrics("[data-dsh-qwen-engine]", [
      ["量化", engine.quant || "—"],
      ["模型", stats.model || "—"],
      ["引擎", stats.engine_version || "—"],
      ["上下文", qwenFormatInt(engine.context)],
      ["KV 池上限", qwenFormatInt(engine.elastic_kv_ceiling)],
      ["槽位 请求/授权", qwenFormatInt(engine.batch_slots_asked) + " / " + qwenFormatInt(engine.batch_slots_granted)],
      ["Spec", qwenFormatInt(engine.spec)],
      ["专家缓存", qwenFormatInt(engine.expert_cache_mib) + " MiB"],
      ["专家槽位", qwenFormatInt(engine.expert_slots) + " / " + qwenFormatInt(engine.expert_total)],
      ["显存空闲", qwenFormatInt(engine.vram_free_mib) + " MiB"],
      ["专家 RAM", qwenFormatInt(engine.ram_experts_mib) + " MiB"],
      ["KV 常驻", qwenFormatInt(engine.kv_resident) + " tokens"],
      ["会话缓存配额", qwenFormatInt(engine.conversation_cache_mib) + " MiB"],
      ["停放会话", qwenFormatInt(conversation.parked) + " · " + qwenFormatBytes(conversation.bytes)],
      ["驱逐次数", qwenFormatInt(conversation.evictions)],
      ["PCIe 专家", engine.pcie_frac === null || engine.pcie_frac === undefined ? "—" : String(engine.pcie_frac)],
      ["池线程", qwenFormatInt(engine.pool_workers)],
      ["Arena", qwenFormatInt(engine.arena_mib) + " MiB"],
    ]);

    qwenRenderMetrics("[data-dsh-qwen-totals]", [
      ["累计请求", qwenFormatCompact(totals.requests)],
      ["累计提示", qwenFormatCompact(totals.prompt_tokens) + " tokens"],
      ["累计复用", qwenFormatCompact(totals.reused_tokens) + " tokens"],
      ["累计生成", qwenFormatCompact(totals.written_tokens) + " tokens"],
      ["最佳解码", qwenFormatRate(best.decode_tps)],
      ["最佳预填充", qwenFormatRate(best.prefill_tps)],
      ["预填充耗时", qwenFormatMsAsUptime(totals.prompt_ms)],
      ["解码耗时", qwenFormatMsAsUptime(totals.decode_ms)],
      ["运行时间", qwenFormatUptime(stats.uptime_s)],
      ["活动请求", qwenFormatInt(system.in_flight)],
    ]);

    var footerParts = [];
    if (gpu.name) footerParts.push(gpu.name);
    if (system.driver) footerParts.push("驱动 " + system.driver);
    if (system.cuda) footerParts.push("CUDA " + system.cuda);
    if (qwenIsNumber(cpu.cores) && qwenIsNumber(cpu.threads)) footerParts.push(cpu.cores + "C/" + cpu.threads + "T");
    qwenSetText("[data-dsh-qwen-footer]", footerParts.length > 0 ? footerParts.join(" · ") : "—");
  }

  function refreshQwenStats() {
    if (qwenStatsRefreshing) return;
    qwenStatsRefreshing = true;
    qwenLastStatsRefresh = Date.now();
    var done = function () {
      qwenStatsRefreshing = false;
      qwenRenderStats();
    };
    fetch("/api/qwen-service.stats", { cache: "no-store", credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) return null;
        return response.json().catch(function () { return null; });
      })
      .then(function (data) {
        qwenStats = data && data.available === true ? data : null;
      })
      .catch(function () {
        qwenStats = null;
      })
      .then(done, done);
  }

  function renderQwenPanel() {
    if (qwenPanel === null) return;
    var state = qwenState.state || "unknown";
    var badgeText = {
      running: "运行中",
      starting: "启动中",
      stopping: "停止中",
      stopped: "已停止",
      error: "错误",
      unknown: "检查中"
    };
    var badge = qwenPanel.querySelector("[data-dsh-qwen-badge]");
    if (badge !== null) {
      badge.textContent = badgeText[state] || state;
      badge.setAttribute("data-state", state);
    }
    var statusDot = qwenPanel.querySelector("[data-dsh-qwen-status-dot]");
    if (statusDot !== null) statusDot.style.background = qwenStateColor(state);
    var statusText = qwenPanel.querySelector("[data-dsh-qwen-status-text]");
    if (statusText !== null) {
      if (state === "running") {
        var context = qwenState.max_context ? (" · 上下文 " + Number(qwenState.max_context).toLocaleString()) : "";
        statusText.textContent = "已加载 · 端口 8080" + context;
      } else if (state === "starting") {
        statusText.textContent = "正在加载模型，约需 20 秒…";
      } else if (state === "stopping") {
        statusText.textContent = "正在停止服务…";
      } else if (state === "stopped") {
        statusText.textContent = "服务未运行";
      } else if (state === "error") {
        statusText.textContent = "无法获取服务状态";
      } else {
        statusText.textContent = "正在检查服务状态…";
      }
    }
    var toggle = qwenPanel.querySelector("[data-dsh-qwen-toggle]");
    var toggleText = qwenPanel.querySelector("[data-dsh-qwen-toggle-text]");
    if (toggle !== null) {
      var active = state === "running" || state === "starting" || state === "stopping";
      toggle.setAttribute("aria-checked", active ? "true" : "false");
      toggle.disabled = qwenBusy || state === "stopping";
      if (toggleText !== null) {
        if (qwenBusy) toggleText.textContent = active ? "正在处理…" : "请稍候…";
        else if (state === "running") toggleText.textContent = "停止服务";
        else if (state === "starting") toggleText.textContent = "停止服务（启动中）";
        else if (state === "stopping") toggleText.textContent = "正在停止…";
        else if (state === "unknown") toggleText.textContent = "刷新状态";
        else toggleText.textContent = "启动服务";
      }
    }
    var errorBox = qwenPanel.querySelector("[data-dsh-qwen-error]");
    if (errorBox !== null) {
      var message = qwenState && qwenState.ok === false ? (qwenState.error || "操作失败") : "";
      errorBox.textContent = message;
      errorBox.hidden = message === "";
    }
    updateQwenTabDot();
    qwenRenderStats();
  }

  function refreshQwenStatus() {
    if (qwenRefreshing) return;
    qwenRefreshing = true;
    qwenLastRefresh = Date.now();
    var done = function () {
      qwenRefreshing = false;
      renderQwenPanel();
      updateQwenTabDot();
    };
    fetch("/api/qwen-service.status", { cache: "no-store", credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) return { ok: false, state: "error", error: "状态接口 HTTP " + response.status };
        return response.json().catch(function () {
          return { ok: false, state: "error", error: "状态接口返回格式异常" };
        });
      })
      .then(function (data) {
        if (data && typeof data === "object") qwenState = data;
        else qwenState = { ok: false, state: "error", error: "状态接口返回异常" };
      })
      .catch(function () {
        qwenState = { ok: false, state: "error", error: "无法获取服务状态" };
      })
      .then(done, done);
  }

  function toggleQwen() {
    if (qwenBusy) return;
    var state = qwenState.state || "unknown";
    if (state === "unknown") {
      refreshQwenStatus();
      return;
    }
    if (state === "stopping") return;
    var action = (state === "running" || state === "starting") ? "stop" : "start";
    qwenBusy = true;
    renderQwenPanel();
    var done = function () {
      qwenBusy = false;
      renderQwenPanel();
      refreshQwenStatus();
    };
    fetch("/api/qwen-service." + action, { method: "POST", cache: "no-store", credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) return { ok: false, state: "error", error: "服务接口 HTTP " + response.status };
        return response.json().catch(function () {
          return { ok: false, state: "error", error: "服务接口返回格式异常" };
        });
      })
      .then(function (data) {
        if (data && typeof data === "object") qwenState = data;
      })
      .catch(function () {
        qwenState = { ok: false, state: "error", error: action === "start" ? "启动请求失败" : "停止请求失败" };
      })
      .then(done, done);
  }

  function activateQwen() {
    if (qwenActive) {
      showQwenPanel();
      refreshQwenStatus();
      if (qwenState.state === "running") refreshQwenStats();
      return;
    }
    if (filesActive) deactivateFiles();
    qwenActive = true;
    var tablist = findTablist();
    if (tablist !== null) {
      var activeClass = activeClassOf(tablist);
      if (activeClass !== null) customActiveClass = activeClass;
      var current = nativeTabs(tablist).filter(function (tab) {
        return tab.getAttribute("aria-selected") === "true";
      })[0];
      if (current !== undefined) {
        if (customActiveClass !== null) current.classList.remove(customActiveClass);
        current.setAttribute("aria-selected", "false");
        savedActiveTabQ = { tab: current, cls: customActiveClass };
      }
      var mine = ensureQwenTab();
      if (mine !== null) {
        clearCustomActive(mine);
        mine.setAttribute("aria-selected", "true");
        if (customActiveClass !== null) mine.classList.add(customActiveClass);
      }
      var ftab = tablist.querySelector("[data-dsh-files-tab]");
      if (ftab !== null && !filesActive) clearCustomActive(ftab);
    }
    showQwenPanel();
    refreshQwenStatus();
    if (qwenState.state === "running") refreshQwenStats();
  }

  function deactivateQwen() {
    if (!qwenActive && qwenPanel === null) return;
    qwenActive = false;
    hideQwenPanel();
    var tablist = findTablist();
    var mine = tablist === null ? null : tablist.querySelector("[data-dsh-qwen-tab]");
    if (mine !== null) {
      mine.setAttribute("aria-selected", "false");
      clearCustomActive(mine);
    }
    if (savedActiveTabQ !== null) {
      savedActiveTabQ.tab.setAttribute("aria-selected", "true");
      if (savedActiveTabQ.cls !== null) savedActiveTabQ.tab.classList.add(savedActiveTabQ.cls);
      savedActiveTabQ = null;
    }
  }

  // ── drawer scrim + auto-close on conversation switch ────────────────────
  function watch() {
    var panel = document.querySelector('[data-slot="sidebar"] > div');
    if (panel === null) {
      window.setTimeout(watch, 400);
      return;
    }

    var sync = function () {
      var open = narrow.matches && panel.getBoundingClientRect().width > 100;
      if (open) addScrim();
      else removeScrim();
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(sync).observe(panel);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    sync();

    // Switching conversation rewrites the document title; that is the signal
    // (the SPA keeps one URL). Collapsing on a title change also covers the
    // "new conversation" button.
    var titleNode = document.head.querySelector("title");
    if (titleNode !== null) {
      new MutationObserver(function () {
        if (narrow.matches && panel.getBoundingClientRect().width > 100) collapseDrawer();
        deactivateFiles();
        deactivateQwen();
      }).observe(titleNode, { childList: true, characterData: true, subtree: true });
    }
  }

  if (NATIVE) {
    // DSH 0.3.0+ owns the drawer and its scrim; only the extra tabs need to
    // release themselves when the conversation changes (the SPA keeps one URL,
    // so a title mutation is the signal).
    var titleNodeNative = document.head.querySelector("title");
    if (titleNodeNative !== null) {
      new MutationObserver(function () {
        deactivateFiles();
        deactivateQwen();
      }).observe(titleNodeNative, { childList: true, characterData: true, subtree: true });
    }
  } else {
    watch();
  }
})();
