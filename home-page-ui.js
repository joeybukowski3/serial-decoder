(function () {
  'use strict';

  var mobileExplainers = window.matchMedia('(max-width: 600px)');
  var resultScrollKeys = {};
  var serialAttempt = 0;

  function setExplainerState(toggle, expanded) {
    var details = document.getElementById(toggle.getAttribute('aria-controls'));
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (details) details.hidden = !expanded;
  }

  function syncExplainers() {
    document.querySelectorAll('[data-home-explainers] .hero-path-toggle').forEach(function (toggle) {
      if (mobileExplainers.matches) {
        toggle.removeAttribute('tabindex');
        setExplainerState(toggle, false);
      } else {
        toggle.setAttribute('tabindex', '-1');
        setExplainerState(toggle, true);
      }
    });
  }

  function bindExplainers() {
    document.querySelectorAll('[data-home-explainers] .hero-path-toggle').forEach(function (toggle) {
      toggle.addEventListener('click', function () {
        if (!mobileExplainers.matches) return;
        setExplainerState(toggle, toggle.getAttribute('aria-expanded') !== 'true');
      });
    });
    if (typeof mobileExplainers.addEventListener === 'function') {
      mobileExplainers.addEventListener('change', syncExplainers);
    } else if (typeof mobileExplainers.addListener === 'function') {
      mobileExplainers.addListener(syncExplainers);
    }
    syncExplainers();
  }

  function stickyHeaderOffset() {
    var header = document.querySelector('nav');
    return Math.ceil(header ? header.getBoundingClientRect().height : 0) + 12;
  }

  function resultIsAlreadyVisible(target, offset) {
    var rect = target.getBoundingClientRect();
    return rect.bottom > offset && rect.top < window.innerHeight;
  }

  function scrollToResults(targetId, attemptKey) {
    var target = document.getElementById(targetId);
    var key = String(attemptKey || 'current');
    if (!target || target.classList.contains('hidden') || resultScrollKeys[targetId] === key) return false;
    resultScrollKeys[targetId] = key;

    var offset = stickyHeaderOffset();
    target.style.scrollMarginTop = offset + 'px';
    if (resultIsAlreadyVisible(target, offset)) return false;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }

  function textOf(id) {
    var el = document.getElementById(id);
    return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function hasDecodedYear(text) {
    return /\b(?:19|20)\d{2}\b/.test(text || '');
  }

  function hideQuickResult() {
    var box = document.getElementById('serialQuickResult');
    if (!box) return;
    box.hidden = true;
    box.textContent = '';
  }

  function appendText(parent, tag, className, text) {
    var el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    parent.appendChild(el);
    return el;
  }

  // Compact year summary under the Decode button, so the answer is visible without scrolling.
  // The full results card below is unchanged.
  function renderQuickResult() {
    var box = document.getElementById('serialQuickResult');
    var results = document.getElementById('serialResults');
    if (!box) return;
    var year = textOf('resultYear');
    if (!results || results.classList.contains('hidden') || !hasDecodedYear(year)) {
      hideQuickResult();
      return;
    }

    var multiple = year.indexOf('/') !== -1;
    var meta = [];
    var month = textOf('resultMonth');
    var age = textOf('resultEstimatedAge');
    if (month && month.length <= 40) meta.push(month);
    if (age && age !== '—' && !multiple) meta.push('Age: ' + age);
    if (multiple) meta.push('More than one year fits; refine in the details');

    box.textContent = '';
    appendText(box, 'p', 'serial-quick-label', multiple ? 'Possible manufacture years' : 'Manufacture date');
    appendText(box, 'p', 'serial-quick-value', year.split('/').map(function (part) { return part.trim(); }).join(' / '));
    if (meta.length) appendText(box, 'p', 'serial-quick-meta', meta.join(' · '));
    var link = appendText(box, 'a', 'serial-quick-link', 'Full details ↓');
    link.href = '#serialResults';
    link.addEventListener('click', function (event) {
      event.preventDefault();
      results.style.scrollMarginTop = stickyHeaderOffset() + 'px';
      results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    box.hidden = false;
  }

  function quickResultFullyVisible() {
    var box = document.getElementById('serialQuickResult');
    if (!box || box.hidden) return false;
    var rect = box.getBoundingClientRect();
    return rect.top >= stickyHeaderOffset() && rect.bottom <= window.innerHeight;
  }

  function bindQuickResultReset() {
    var serial = document.getElementById('serial');
    var brand = document.getElementById('brand');
    if (serial) serial.addEventListener('input', hideQuickResult);
    if (brand) brand.addEventListener('change', hideQuickResult);
  }

  function runSerialResultCallback(callback) {
    var target = document.getElementById('serialResults');
    var nativeScroll = target && target.scrollIntoView;
    var legacyScrollRequested = false;
    if (target && typeof nativeScroll === 'function') {
      target.scrollIntoView = function (options) {
        if (options && options.block === 'start') return nativeScroll.call(target, options);
        legacyScrollRequested = true;
      };
    }
    try {
      if (typeof callback === 'function') callback();
    } finally {
      if (target && typeof nativeScroll === 'function') target.scrollIntoView = nativeScroll;
    }
    renderQuickResult();
    if (legacyScrollRequested && hasDecodedYear(textOf('resultYear'))) {
      serialAttempt += 1;
      var quick = document.getElementById('serialQuickResult');
      if (quick && !quick.hidden) {
        // Bring the compact year summary into view (if it isn't already); the full card stays below it.
        if (!quickResultFullyVisible()) quick.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        scrollToResults('serialResults', 'serial-' + serialAttempt);
      }
    }
  }

  function installLegacyDecoderScrollAdapter() {
    if (typeof window.setLoadingSuccess !== 'function' || window.setLoadingSuccess.homeResultScrollAdapter) return;
    var original = window.setLoadingSuccess;
    var adapted = function (callback) {
      return original(function () { runSerialResultCallback(callback); });
    };
    adapted.homeResultScrollAdapter = true;
    window.setLoadingSuccess = adapted;
  }

  window.HomePageUI = {
    runSerialResultCallback: runSerialResultCallback,
    scrollToResults: scrollToResults,
  };

  bindExplainers();
  bindQuickResultReset();
  if (document.readyState === 'complete') {
    installLegacyDecoderScrollAdapter();
  } else {
    document.addEventListener('DOMContentLoaded', installLegacyDecoderScrollAdapter);
  }
}());
