// KizamuBeam website – progressive enhancement only. The page works without it.
(function () {
  'use strict';

  // 1. Remember an explicit language choice (the German root page only
  //    auto-redirects visitors who have never made one).
  document.querySelectorAll('[data-set-lang]').forEach(function (a) {
    a.addEventListener('click', function () {
      try { localStorage.setItem('kb-lang', a.getAttribute('data-set-lang')); } catch (e) { /* storage blocked */ }
    });
  });

  // 2. Highlight the download card for the visitor's OS.
  var ua = navigator.userAgent || '';
  var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  var os = null;
  if (/iPhone|iPad|iPod|Android/i.test(ua)) os = null;
  else if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) os = 'mac';
  else if (/Win/i.test(platform) || /Windows/i.test(ua)) os = 'win';
  else if (/Linux|X11|CrOS/i.test(platform + ' ' + ua)) os = 'linux';
  if (os) {
    var card = document.querySelector('.dl-card[data-os="' + os + '"]');
    if (card) {
      card.classList.add('is-recommended');
      var btn = card.querySelector('.dl-btn');
      if (btn) { btn.classList.remove('btn-secondary'); btn.classList.add('btn-primary'); }
    }
  }

  // 3. Point the buttons straight at the installer files of the newest
  //    stable release. Nightly builds and release candidates are published as
  //    prereleases and skipped, so visitors always get the current stable
  //    version. The Virtual Machine buttons take its newest release. App releases come from KizamuBeam/kizamubeam, Virtual Machine
  //    releases from KizamuBeam/kizamubeam-vm (with a fallback to legacy vm-v*
  //    tags in KizamuBeam/kizamubeam while a first release is still building).
  //    On any failure the generic Releases links stay in place.
  if (!window.fetch || !document.querySelector('[data-dl], [data-vm-dl]')) return;
  var API = 'https://api.github.com/repos/KizamuBeam/kizamubeam/releases?per_page=100';
  var VM_API = 'https://api.github.com/repos/KizamuBeam/kizamubeam-vm/releases?per_page=10';
  var ctrl = window.AbortController ? new AbortController() : null;
  var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 6000);
  var isVm = function (x) { return /^vm-/i.test(String(x.tag_name || '')); };
  var safe = function (a) { return a && /^https:\/\/github\.com\//.test(a.browser_download_url); };
  var usable = function (x) { return x && !x.draft && Array.isArray(x.assets) && x.assets.length; };
  // Stable = not marked as prerelease and no suffix such as -nightly.N or -rc.N.
  var stable = function (x) { return !x.prerelease && /^v?\d+\.\d+\.\d+$/.test(String(x.tag_name || '')); };

  // Installer files of one release: mac / win / linux plus extra Linux packages.
  var installers = function (assets) {
    var pick = function (re, not) {
      return assets.find(function (a) { return re.test(a.name) && !(not && not.test(a.name)); });
    };
    return {
      mac: pick(/\.dmg$/i),
      win: pick(/-setup\.exe$/i) || pick(/\.exe$/i) || pick(/\.msi$/i),
      linux: pick(/\.AppImage$/i, /\.(sig|zsync)$/i),
      extra: [pick(/\.deb$/i), pick(/\.rpm$/i, /\.sig$/i)].filter(Boolean),
    };
  };

  var setLinks = function (attr, found) {
    ['mac', 'win', 'linux'].forEach(function (k) {
      var a = found[k];
      var link = document.querySelector('[' + attr + '="' + k + '"]');
      if (safe(a) && link) {
        link.href = a.browser_download_url;
        link.setAttribute('title', a.name);
      }
    });
  };

  var setVersion = function (sel, rel, prefix) {
    var version = String(rel.tag_name || rel.name || '').replace(prefix, '');
    var lead = document.querySelector(sel);
    if (lead && version && /^[\w.\-+]{1,40}$/.test(version)) {
      lead.textContent = lead.getAttribute('data-template').replace('{version}', version);
    }
  };

  var applyVm = function (vm) {
    if (!vm) return;
    setLinks('data-vm-dl', installers(vm.assets));
    setVersion('[data-vm-lead]', vm, /^(?:vm-)?v/i);
  };

  var getJson = function (url) {
    return fetch(url, { headers: { Accept: 'application/vnd.github+json' }, signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (list) { return Array.isArray(list) ? list : []; })
      .catch(function () { return []; });
  };

  Promise.all([getJson(API), getJson(VM_API)])
    .then(function (res) {
      clearTimeout(timer);
      var list = res[0];
      var vmList = res[1];

      // KizamuBeam itself
      var rel = list.find(function (x) { return usable(x) && !isVm(x) && stable(x); });
      if (rel) {
        var found = installers(rel.assets);
        setLinks('data-dl', found);
        var more = document.querySelector('[data-dl-more]');
        if (more && found.extra.length) {
          found.extra.forEach(function (a) {
            if (!safe(a)) return;
            var el = document.createElement('a');
            el.href = a.browser_download_url;
            el.textContent = a.name.replace(/^.*(\.[a-z]+)$/i, '$1');
            el.setAttribute('title', a.name);
            more.appendChild(el);
          });
          more.hidden = false;
        }
        setVersion('[data-dl-lead]', rel, /^v/i);
      }

      // KizamuBeam Virtual Machine (a release still building has no assets yet
      // and is skipped, so the buttons fall back to the previous version)
      var vm = vmList.find(usable) || list.find(function (x) { return usable(x) && isVm(x); });
      applyVm(vm);
    })
    .catch(function () { clearTimeout(timer); });
})();
