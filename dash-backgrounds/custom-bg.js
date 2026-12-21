/* custom-bg.js — "My image" uploads for a dashboard Background picker (classic script, zero dependencies).
   Ported from C-12 Accommodation-DASH (addCustomBgFile / removeCustomBgById / bgCardHtml / bindBgCard).
   Pictures never leave the device: shrunk to <= 1920 px WebP in the browser, kept in IndexedDB.

   <script src="dash-backgrounds/custom-bg.js"></script>      (after the page's own bg code is defined, or at the end of <body>)
   CustomBg.init({
     key:      'app',                      // storage prefix, unique per system: localStorage <key>:bgcustomid / <key>:bgdim, IndexedDB dashbg_<key>
     setBg:    function (id) { ... },      // the system's own setBg (must accept 'custom'; '' = Plain)
     rerender: function () { ... },        // redraw the picker after add / use / remove
     lang:     function () { return 'en'; }// optional; default tries i18next, a numeric `lang` (0 ko,1 en,2 vi,3 zh,4 ja) and <html lang>
     toast:    function (msg) { ... },     // optional; without it the message shows under the file input
     style:    { surface, text, border, brand, muted }   // CSS values or var(--x) names of the host system
   });
   Picker: put CustomBg.tilesHtml(cur) inside the thumbnail grid and CustomBg.uploadHtml(cur) right after it. */
(function (root) {
  'use strict';
  var MAX_BYTES = 10 * 1024 * 1024, MAX_COUNT = 8, MAX_SIDE = 1920;
  var T = {
    en: { mine: 'My image', title: 'Use your own image', desc: '— up to {n} images; they stay on this device only and are not uploaded anywhere.', full: 'You already have {n} images. Remove one first.', type: 'Please choose a JPG, PNG or WebP image under 10 MB.', size: 'That image is larger than 10 MB.', saved: 'Image added and applied.', dim: 'Darken', remove: 'Remove my image', confirm: 'It will be deleted from this device and cannot be recovered. If it is your current background, the background goes back to Plain.', confirmTitle: 'Delete this image?', ok: 'Delete', cancel: 'Cancel', removed: 'Image deleted.', rights: 'Only use images you have the right to use.' },
    ko: { mine: '내 이미지', title: '내 이미지 사용', desc: '— 최대 {n}장. 이 기기에만 저장되며 어디에도 업로드되지 않습니다.', full: '이미 {n}장이 있습니다. 먼저 하나를 삭제하세요.', type: '10MB 이하의 JPG, PNG, WebP 이미지를 선택하세요.', size: '이미지가 10MB보다 큽니다.', saved: '이미지를 추가하고 적용했습니다.', dim: '어둡게', remove: '내 이미지 삭제', confirm: '이 기기에서 삭제되며 복구할 수 없습니다. 현재 배경이면 배경이 기본(없음)으로 돌아갑니다.', confirmTitle: '이 이미지를 삭제할까요?', ok: '삭제', cancel: '취소', removed: '이미지를 삭제했습니다.', rights: '사용 권리가 있는 이미지만 사용하세요.' },
    vi: { mine: 'Ảnh của tôi', title: 'Dùng ảnh của bạn', desc: '— tối đa {n} ảnh; chỉ lưu trên thiết bị này, không tải lên đâu cả.', full: 'Bạn đã có {n} ảnh. Hãy xóa bớt một ảnh trước.', type: 'Hãy chọn ảnh JPG, PNG hoặc WebP dưới 10 MB.', size: 'Ảnh lớn hơn 10 MB.', saved: 'Đã thêm và áp dụng ảnh.', dim: 'Làm tối', remove: 'Xóa ảnh của tôi', confirm: 'Ảnh sẽ bị xóa khỏi thiết bị này và không thể khôi phục. Nếu đang là nền hiện tại, nền sẽ trở về Trơn.', confirmTitle: 'Xóa ảnh này?', ok: 'Xóa', cancel: 'Hủy', removed: 'Đã xóa ảnh.', rights: 'Chỉ dùng ảnh bạn có quyền sử dụng.' },
    zh: { mine: '我的图片', title: '使用自己的图片', desc: '— 最多 {n} 张；仅保存在此设备，不会上传到任何地方。', full: '已有 {n} 张图片，请先删除一张。', type: '请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。', size: '图片超过 10 MB。', saved: '图片已添加并应用。', dim: '变暗', remove: '删除我的图片', confirm: '图片将从此设备删除且无法恢复。若它是当前背景，背景将恢复为无背景。', confirmTitle: '删除这张图片？', ok: '删除', cancel: '取消', removed: '图片已删除。', rights: '请只使用你有权使用的图片。' },
    ja: { mine: 'マイ画像', title: '自分の画像を使う', desc: '— 最大 {n} 枚。この端末にだけ保存され、どこにもアップロードされません。', full: 'すでに {n} 枚あります。先に1枚削除してください。', type: '10 MB 以下の JPG、PNG、WebP 画像を選んでください。', size: '画像が 10 MB を超えています。', saved: '画像を追加して適用しました。', dim: '暗くする', remove: 'マイ画像を削除', confirm: 'この端末から削除され、元に戻せません。現在の背景の場合は背景なしに戻ります。', confirmTitle: 'この画像を削除しますか？', ok: '削除', cancel: 'キャンセル', removed: '画像を削除しました。', rights: '使用する権利のある画像のみ使ってください。' }
  };
  var opts = null, list = [], dbp = null;

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(opts.key + ':' + k); if (v === null) localStorage.removeItem(opts.key + ':' + k); else localStorage.setItem(opts.key + ':' + k, v); } catch (e) {} return null; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function curLang() {
    var l = '';
    try { if (opts && opts.lang) l = opts.lang(); } catch (e) {}
    if (!l) {
      if (root.i18next && root.i18next.language) l = root.i18next.language;
      else if (typeof root.lang === 'number') l = ['ko', 'en', 'vi', 'zh', 'ja'][root.lang] || 'en';
      else if (typeof root.lang === 'string') l = root.lang;
      else l = document.documentElement.lang || 'en';
    }
    return String(l).slice(0, 2).toLowerCase();
  }
  function tx(k, v) {
    var s = (T[curLang()] || T.en)[k] || T.en[k] || k;
    if (v) for (var n in v) s = s.replace('{' + n + '}', v[n]);
    return s;
  }
  function msg(m) { if (opts.toast) { try { opts.toast(m); return; } catch (e) {} } var el = document.getElementById('cbMsg'); if (el) el.textContent = m; }

  /* ---- storage (IndexedDB, own database per system) ---- */
  function db() {
    if (!dbp) dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('dashbg_' + opts.key, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function idb(mode, key, val) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var st = d.transaction('kv', mode === 'get' ? 'readonly' : 'readwrite').objectStore('kv');
        var rq = mode === 'get' ? st.get(key) : mode === 'put' ? st.put(val, key) : st.delete(key);
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { rej(rq.error); };
      });
    });
  }
  function persist() { return idb('put', 'customBgs', list.map(function (x) { return { id: x.id, blob: x.blob }; })); }

  /* ---- state ---- */
  function dim() { var d = parseInt(ls('bgdim'), 10) || 0; return Math.min(60, Math.max(0, d)); }
  function activeId() { return ls('bgcustomid') || ''; }
  function active() { var id = activeId(); for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return list[0] || null; }
  function isShowing() { return document.documentElement.getAttribute('data-bg') === 'custom'; }
  function apply() {
    var el = document.documentElement, a = active();
    if (!a) { el.style.removeProperty('--custom-bg'); return; }
    var d = dim() / 100;
    el.style.setProperty('--custom-bg', (d ? 'linear-gradient(rgba(0,0,0,' + d + '),rgba(0,0,0,' + d + ')),' : '') + 'url("' + a.url + '")');
  }
  function load() {
    return idb('get', 'customBgs').then(function (arr) {
      list = (arr || []).map(function (x) { return { id: x.id, blob: x.blob, url: URL.createObjectURL(x.blob) }; });
    }).catch(function () { list = []; }).then(function () {
      apply();
      if (!list.length && isShowing()) opts.setBg('');
    });
  }
  function add(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return Promise.reject(new Error(tx('type')));
    if (file.size > MAX_BYTES) return Promise.reject(new Error(tx('size')));
    if (list.length >= MAX_COUNT) return Promise.reject(new Error(tx('full', { n: MAX_COUNT })));
    return createImageBitmap(file).then(function (bmp) {
      var sc = Math.min(1, MAX_SIDE / bmp.width), cv = document.createElement('canvas');
      cv.width = Math.round(bmp.width * sc); cv.height = Math.round(bmp.height * sc);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); // redraw drops EXIF/metadata
      return new Promise(function (r) { cv.toBlob(r, 'image/webp', 0.85); });
    }).then(function (blob) {
      if (!blob) throw new Error(tx('type'));
      var item = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), blob: blob, url: URL.createObjectURL(blob) };
      list.push(item);
      return persist().then(function () { return item; }, function () { list.pop(); URL.revokeObjectURL(item.url); throw new Error(tx('type')); });
    }, function () { throw new Error(tx('type')); });
  }
  function use(id) { ls('bgcustomid', id); apply(); opts.setBg('custom'); }
  function remove(id) {
    var i = -1; list.forEach(function (x, n) { if (x.id === id) i = n; });
    if (i < 0) return Promise.resolve();
    var a = active(), wasActive = isShowing() && a && a.id === id;
    URL.revokeObjectURL(list[i].url); list.splice(i, 1);
    return persist().catch(function () {}).then(function () {
      if (activeId() === id) ls('bgcustomid', null);
      apply();
      if (wasActive || !list.length) opts.setBg('');
    });
  }

  /* ---- confirm dialog (own, so no system's dialog is needed) ---- */
  function confirmDelete() {
    return new Promise(function (done) {
      var st = opts.style, prev = document.activeElement, ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px';
      ov.innerHTML = '<div role="alertdialog" aria-modal="true" aria-labelledby="cbCfT" aria-describedby="cbCfD" style="background:' + st.surface + ';color:' + st.text + ';border:1px solid ' + st.border + ';border-radius:12px;padding:20px;max-width:380px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.35)">' +
        '<div id="cbCfT" style="font-weight:700;font-size:15px;margin-bottom:8px">' + esc(tx('confirmTitle')) + '</div>' +
        '<div id="cbCfD" style="font-size:13px;line-height:1.5;margin-bottom:16px">' + esc(tx('confirm')) + '</div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" data-cf="no" style="padding:7px 14px;border-radius:8px;border:1px solid ' + st.border + ';background:transparent;color:' + st.text + ';cursor:pointer">' + esc(tx('cancel')) + '</button>' +
        '<button type="button" data-cf="yes" style="padding:7px 14px;border-radius:8px;border:1px solid #b42318;background:#b42318;color:#fff;cursor:pointer">' + esc(tx('ok')) + '</button></div></div>';
      function fin(v) { document.removeEventListener('keydown', onKey, true); ov.remove(); if (prev && prev.focus) try { prev.focus(); } catch (e) {} done(v); }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fin(false); }
        else if (e.key === 'Tab') { var b = ov.querySelectorAll('button'); if (e.shiftKey && document.activeElement === b[0]) { e.preventDefault(); b[b.length - 1].focus(); } else if (!e.shiftKey && document.activeElement === b[b.length - 1]) { e.preventDefault(); b[0].focus(); } }
      }
      ov.addEventListener('click', function (e) { var b = e.target.closest('[data-cf]'); if (b) fin(b.getAttribute('data-cf') === 'yes'); else if (e.target === ov) fin(false); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(ov);
      ov.querySelector('[data-cf="no"]').focus();
    });
  }

  /* ---- picker markup ---- */
  function tilesHtml(cur) {
    var st = opts.style, a = active();
    return list.map(function (c, i) {
      var on = cur === 'custom' && a && a.id === c.id, label = tx('mine') + ' ' + (i + 1);
      return '<div style="position:relative">' +
        '<button type="button" role="radio" aria-checked="' + !!on + '" data-cb-use="' + c.id + '" style="width:100%;text-align:left;cursor:pointer;padding:6px;border-radius:12px;background:' + st.surface + ';color:' + st.text + ';border:2px solid ' + (on ? st.brand : st.border) + '">' +
        '<div style="aspect-ratio:16/10;border-radius:8px;background:url(' + c.url + ') center/cover no-repeat;border:1px solid ' + st.border + '"></div>' +
        '<div style="font-size:13px;font-weight:' + (on ? 700 : 500) + ';margin:6px 2px 2px">' + esc(label) + '</div></button>' +
        '<button type="button" data-cb-del="' + c.id + '" aria-label="' + esc(tx('remove') + ' ' + (i + 1)) + '" title="' + esc(tx('remove')) + '" style="position:absolute;top:10px;right:10px;width:28px;height:28px;border-radius:50%;border:1px solid #b42318;background:#fff;color:#b42318;cursor:pointer;font-size:14px;line-height:1;padding:0">🗑</button></div>';
    }).join('');
  }
  function uploadHtml(cur) {
    var st = opts.style;
    return '<div style="grid-column:1/-1;margin-top:14px;max-width:820px">' +
      '<div style="font-weight:600;font-size:13px;margin-bottom:6px">' + esc(tx('title')) + ' <span style="font-weight:400;color:' + st.muted + ';font-size:12px">' + esc(tx('desc', { n: MAX_COUNT })) + ' (' + list.length + '/' + MAX_COUNT + ')</span></div>' +
      '<input type="file" id="cbFile" multiple accept="image/jpeg,image/png,image/webp" aria-label="' + esc(tx('title')) + '"' + (list.length >= MAX_COUNT ? ' disabled' : '') + '>' +
      (cur === 'custom' ? '<div style="margin-top:8px"><label for="cbDim" style="font-size:12px;color:' + st.muted + '">' + esc(tx('dim')) + '</label> <input type="range" id="cbDim" min="0" max="60" step="5" value="' + dim() + '"></div>' : '') +
      '<div id="cbMsg" role="status" style="font-size:12px;color:' + st.muted + ';margin-top:6px;min-height:16px"></div>' +
      '<div style="font-size:11px;color:' + st.muted + ';margin-top:2px">' + esc(tx('rights')) + '</div></div>';
  }

  /* ---- events: one delegated set on document, so re-rendered pickers keep working ---- */
  function bind() {
    document.addEventListener('click', function (e) {
      var del = e.target.closest && e.target.closest('[data-cb-del]');
      if (del) {
        confirmDelete().then(function (ok) {
          if (!ok) return;
          return remove(del.getAttribute('data-cb-del')).then(function () { opts.rerender(); msg(tx('removed')); });
        });
        return;
      }
      var cu = e.target.closest && e.target.closest('[data-cb-use]');
      if (cu) { use(cu.getAttribute('data-cb-use')); opts.rerender(); }
    });
    document.addEventListener('change', function (e) {
      if (!e.target || e.target.id !== 'cbFile') return;
      var fi = e.target, files = Array.prototype.slice.call(fi.files || []);
      if (!files.length) return;
      var last = null, errs = [];
      files.reduce(function (p, f) {
        return p.then(function () { return add(f); }).then(function (it) { last = it; }, function (err) { errs.push(f.name + ': ' + (err && err.message ? err.message : tx('type'))); });
      }, Promise.resolve()).then(function () {
        if (last) { use(last.id); opts.rerender(); msg(tx('saved')); }
        var m = document.getElementById('cbMsg'); if (m && errs.length) m.textContent = errs.join(' · ');
        fi.value = '';
      });
    });
    document.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'cbDim') { ls('bgdim', e.target.value); apply(); }
    });
  }

  /* ---- cycle button support: ...presets, then each upload ---- */
  function cycle(presets, name) {
    var cur = document.documentElement.getAttribute('data-bg') || '', a = active();
    var keys = presets.filter(function (x) { return x !== 'custom'; }).concat(list.map(function (x) { return 'custom:' + x.id; }));
    var curKey = cur === 'custom' && a ? 'custom:' + a.id : cur;
    var next = keys[(keys.indexOf(curKey) + 1) % keys.length], label;
    if (next.indexOf('custom:') === 0) { use(next.slice(7)); label = tx('mine') + ' ' + (keys.indexOf(next) - presets.filter(function (x) { return x !== 'custom'; }).length + 1); }
    else { opts.setBg(next); label = name(next); }
    return label;
  }

  root.CustomBg = {
    init: function (o) {
      opts = o;
      opts.style = Object.assign({ surface: '#f1f5f9', text: '#0f172a', border: '#e2e8f0', brand: '#2563eb', muted: '#64748b' }, o.style || {});
      bind();
      return (this.ready = load());
    },
    count: function () { return list.length; },
    tilesHtml: tilesHtml, uploadHtml: uploadHtml, cycle: cycle, apply: apply,
    use: use, remove: remove, add: add, MAX_COUNT: MAX_COUNT, text: tx
  };
})(window);
