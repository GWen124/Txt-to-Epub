/*!
 * TXT / EPUB — theme controller
 * 在首次绘制前恢复主题：默认跟随系统，可手动切换浅色 / 深色并记住选择。
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'txt-epub-theme';
  var MODES = ['system', 'light', 'dark'];
  var LABELS = { system: '跟随系统', light: '浅色', dark: '深色' };
  var META_COLORS = { light: '#f3f3f3', dark: '#0b0b0b' };
  var root = document.documentElement;
  var media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var currentMode = 'system';
  var currentResolved = 'light';

  function normalizeMode(mode) {
    return MODES.indexOf(mode) !== -1 ? mode : 'system';
  }

  function readStoredMode() {
    try {
      return normalizeMode(window.localStorage.getItem(STORAGE_KEY) || 'system');
    } catch (error) {
      return 'system';
    }
  }

  function storeMode(mode) {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch (error) {
      // 隐私模式或禁用存储时，本次会话内仍然可以切换主题。
    }
  }

  function systemTheme() {
    return media && media.matches ? 'dark' : 'light';
  }

  function resolveTheme(mode) {
    return mode === 'system' ? systemTheme() : mode;
  }

  function updateMeta(theme) {
    var meta = document.getElementById('themeColorMeta') || document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', META_COLORS[theme]);
  }

  function updateButton() {
    var button = document.getElementById('themeToggle');
    if (!button) return;
    var label = LABELS[currentMode];
    var labelElement = document.getElementById('themeToggleLabel');
    if (labelElement) labelElement.textContent = label;
    button.setAttribute('data-mode', currentMode);
    button.setAttribute('data-resolved', currentResolved);
    button.setAttribute('aria-label', '切换主题，当前：' + label);
    button.setAttribute('title', '主题：' + label + '（点击切换）');
  }

  function applyTheme(mode, persist) {
    currentMode = normalizeMode(mode);
    currentResolved = resolveTheme(currentMode);
    root.setAttribute('data-theme', currentResolved);
    root.setAttribute('data-theme-mode', currentMode);
    root.style.colorScheme = currentResolved;
    if (persist) storeMode(currentMode);
    updateMeta(currentResolved);
    updateButton();
  }

  function cycleTheme() {
    if (currentMode === 'system') {
      // 首次点击立即切到与当前系统外观相反的显式主题，保证肉眼可见的变化。
      applyTheme(currentResolved === 'dark' ? 'light' : 'dark', true);
      return;
    }
    var system = systemTheme();
    // 再点一次切到另一显式主题，第三次回到跟随系统。
    if (currentMode === system) applyTheme('system', true);
    else applyTheme(system, true);
  }

  function handleSystemChange() {
    if (currentMode === 'system') applyTheme('system', false);
  }

  if (media) {
    if (typeof media.addEventListener === 'function') media.addEventListener('change', handleSystemChange);
    else if (typeof media.addListener === 'function') media.addListener(handleSystemChange);
  }

  window.addEventListener('storage', function (event) {
    if (event.key === STORAGE_KEY) applyTheme(event.newValue || 'system', false);
  });

  function bindButton() {
    var button = document.getElementById('themeToggle');
    if (!button) return;
    updateButton();
    button.addEventListener('click', cycleTheme);
  }

  // 立即应用，保证样式表解析前就确定主题，避免深浅色闪烁。
  applyTheme(readStoredMode(), false);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindButton);
  else bindButton();

  window.EpubTheme = {
    storageKey: STORAGE_KEY,
    modes: MODES.slice(),
    getMode: function () { return currentMode; },
    getResolved: function () { return currentResolved; },
    setMode: function (mode) { applyTheme(mode, true); },
    cycle: cycleTheme
  };
})();
