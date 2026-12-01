/**
 * 預覽圖縮放 / 拖動 / 放大檢視 —— customize 彈層（embed iframe）用。
 *
 * 為什麼要做：彈層空間小，長款產品（斜挎包）織字縮到看不清；客戶確認圖案
 * 前必須能放大看細節。控制項：
 *   · +/- 按鈕縮放（1–6 倍），百分比按鈕一鍵復原
 *   · 滾輪／觸控板 pinch 縮放（以指針為中心）；已放大時普通滾輪也縮放
 *   · 放大後可拖動平移（滑鼠／觸控），雙擊在 1× 與 2.5× 間切換
 *   · ⤢ 把預覽撐滿整個視口（iframe 彈層內 = 撐滿彈層），Esc 退出
 *
 * 注意：#preview 的 src 每次改色都會更新，transform 狀態刻意保留——
 * 客戶放大檢查某處細節後換色，應該停在原處對比，而不是被彈回原大小。
 */
(function () {
  'use strict';

  var MIN = 1, MAX = 6;

  function init() {
    var card = document.getElementById('preview-card');
    var wrap = document.getElementById('img-wrap');
    var img = document.getElementById('preview');
    if (!card || !wrap || !img || card._zoomReady) return;
    card._zoomReady = true;

    // 關鍵：停用 <img> 原生拖放。否則滑鼠拖動平移會被瀏覽器判定為「拖走圖片」，
    // 觸發 pointercancel（線上實測拖 60px 只吃到第一步 12px 就被取消）。
    img.draggable = false;
    wrap.addEventListener('dragstart', function (e) { e.preventDefault(); });

    var scale = 1, tx = 0, ty = 0;
    var pointers = new Map();     // pointerId → {x,y}
    var pinch = null;             // {dist, cx, cy}
    var panning = false, lastX = 0, lastY = 0, moved = 0;

    var levelBtn = card.querySelector('[data-zoom="reset"]');

    // ── 放大檢視的關閉按鈕（僅 is-full 時顯示）──────────────────
    // 為什麼要有：embed 彈層本身在外框右上角也有一個 ×，那是「關閉整個定制彈層」，
    // 客戶放大檢視後點它會整個彈層被關掉、被推回產品頁。這顆 ✕ 屬於放大檢視自己，
    // 點它只退出放大、回到定制頁（改色／上傳圖片），彈層不會被關掉。
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ptool ptool--close';
    closeBtn.setAttribute('data-zoom', 'exit-full');
    closeBtn.setAttribute('aria-label', 'Close enlarged view');
    closeBtn.setAttribute('title', 'Close enlarged view 關閉放大');
    closeBtn.textContent = '✕';
    card.appendChild(closeBtn);

    function clampPan() {
      if (scale <= 1) { tx = 0; ty = 0; return; }
      var mx = (img.offsetWidth * (scale - 1)) / 2;
      var my = (img.offsetHeight * (scale - 1)) / 2;
      tx = Math.min(mx, Math.max(-mx, tx));
      ty = Math.min(my, Math.max(-my, ty));
    }

    function apply() {
      clampPan();
      img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
      card.classList.toggle('is-zoomed', scale > 1);
      if (levelBtn) levelBtn.textContent = Math.round(scale * 100) + '%';
    }

    /** 以視口座標 (cx, cy) 為不動點縮放。 */
    function zoomAt(factor, cx, cy) {
      var ns = Math.min(MAX, Math.max(MIN, scale * factor));
      if (ns === scale) { apply(); return; }
      var r = img.getBoundingClientRect();
      var prx = cx - (r.left + r.width / 2);
      var pry = cy - (r.top + r.height / 2);
      // 縮放前後指針下的圖案點必須停在原處：t' = t + (p - t)(s - ns)/s
      tx = tx + (prx - tx) * (scale - ns) / scale;
      ty = ty + (pry - ty) * (scale - ns) / scale;
      scale = ns;
      apply();
    }

    function zoomBy(factor) {
      var r = img.getBoundingClientRect();
      zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
    }

    function reset() {
      scale = 1; tx = 0; ty = 0;
      apply();
    }

    function toggleFull() {
      var on = card.classList.toggle('is-full');
      var btn = card.querySelector('[data-zoom="full"]');
      if (btn) btn.textContent = on ? '⤡' : '⤢';
      if (on) reset();
      apply();
    }

    // ── 工具列 ────────────────────────────────────────────────
    card.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-zoom]');
      if (!btn) return;
      e.preventDefault();
      var act = btn.getAttribute('data-zoom');
      if (act === 'in') zoomBy(1.3);
      else if (act === 'out') zoomBy(1 / 1.3);
      else if (act === 'reset') reset();
      else if (act === 'full') toggleFull();
      else if (act === 'exit-full') { if (card.classList.contains('is-full')) toggleFull(); }
    });

    // ── 滾輪：預設不搶頁面滾動；按住 Ctrl/⌘（觸控板雙指＝帶 ctrlKey）
    //    或已放大時才縮放 ─────────────────────────────────────
    wrap.addEventListener('wheel', function (e) {
      if (!(e.ctrlKey || e.metaKey || scale > 1)) return;
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.0016), e.clientX, e.clientY);
    }, { passive: false });

    // ── 拖動平移 + 雙指捏合（Pointer Events 統一滑鼠/觸控）──────
    wrap.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        var pts = Array.from(pointers.values());
        pinch = {
          dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
          cx: (pts[0].x + pts[1].x) / 2,
          cy: (pts[0].y + pts[1].y) / 2
        };
        panning = false;
      } else if (pointers.size === 1 && scale > 1) {
        panning = true; lastX = e.clientX; lastY = e.clientY; moved = 0;
        card.classList.add('is-panning');
      }
      if (scale > 1 || pointers.size === 2) {
        try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    wrap.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinch) {
        var pts = Array.from(pointers.values());
        var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        var cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2;
        if (pinch.dist > 0 && dist > 0) zoomAt(dist / pinch.dist, cx, cy);
        pinch = { dist: dist, cx: cx, cy: cy };
      } else if (panning) {
        tx += e.clientX - lastX;
        ty += e.clientY - lastY;
        moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
        lastX = e.clientX; lastY = e.clientY;
        apply();
      }
    });

    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        panning = false;
        card.classList.remove('is-panning');
      }
    }
    wrap.addEventListener('pointerup', endPointer);
    wrap.addEventListener('pointercancel', endPointer);

    // 雙擊：1× ↔ 2.5×（點哪裡放大哪裡）
    wrap.addEventListener('dblclick', function (e) {
      e.preventDefault();
      if (scale > 1) reset();
      else zoomAt(2.5, e.clientX, e.clientY);
    });

    // ── 鍵盤 ─────────────────────────────────────────────────
    card.addEventListener('keydown', function (e) {
      if (e.key === '+' || e.key === '=') { zoomBy(1.3); e.preventDefault(); }
      else if (e.key === '-' || e.key === '_') { zoomBy(1 / 1.3); e.preventDefault(); }
      else if (e.key === '0') { reset(); e.preventDefault(); }
      else if (e.key === 'Escape' && card.classList.contains('is-full')) { toggleFull(); }
    });

    // ── 有圖之後才亮出工具列 ─────────────────────────────────
    function markLoaded() { card.classList.add('has-image'); }
    img.addEventListener('load', markLoaded);
    if (img.src && img.complete && img.naturalWidth > 0) markLoaded();

    apply();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  window.PreviewZoom = { init: init };
})();
