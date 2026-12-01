/**
 * 可織文字清洗 —— 全站唯一實作，必須與後端 product_engine.normalize_text 逐字一致。
 *
 * 對象：香港客戶。提示文案一律繁體中文。
 *
 * 規則（順序不可調換）：
 *   1. NFKC 全形→半形：客戶用中文輸入法打出的 ＫＮＩＴ / ２０２６ 必須先歸一，
 *      否則會被白名單當成非法字元清空（舊版就是這個 bug）。
 *   2. 去撇號（' ’ ‘）：1 針寬的撇號在針織上必然糊掉，屬不可織字元。
 *   3. 去不可織字元：保留中文、英文（含重音）、數字、常用中英文標點。
 *   4. 空白壓縮、英文轉大寫（針織字模只有大寫字形）。
 *
 * 為何以「清洗」而非「報錯」：Shopify 下單屬性可能夾帶表情符號，
 * 清洗後仍能正常生產，避免整張訂單漏產；長度超限才交由後端報錯。
 *
 * ⚠ 輸入法（IME）約定：
 *   中文／日文輸入法在「上屏」之前會有一段合成緩衝（composition），此時 input 事件
 *   會帶 isComposing=true。這段期間**絕對不可以改寫 input.value**：
 *   舊版在 input 事件裡無條件寫回清洗後的值（NFKC + 轉大寫），會把合成緩衝清掉，
 *   拼音 nihao 立刻變成 NIHAO 並被當成已上屏內容，接著再打的拼音只能往後堆疊，
 *   實測得到 "NIHAONIHAOMA" —— 客戶永遠打不出「你好」，且很快撞到字數上限再也打不進去。
 *   因此：合成期間只更新字數提示，不動 value；compositionend 後才清洗一次。
 */
(function () {
  'use strict';

  var APOSTROPHE_RE = /['\u2018\u2019]/g;
  // 白名單（取反）：中文含 〇/々、拉丁字母含重音、數字、英文常用標點、中文標點
  var DISALLOWED_RE = new RegExp(
    '[^\\u3005-\\u3007\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff' +
    'A-Za-z\\u00C0-\\u024F' +
    '0-9' +
    ' "\\u201c\\u201d&.,\\-\\u2013\\u2014_\\u00b7:;!?()\\[\\]/\\\\+*#@%\\u00b0' +
    '\\u3001\\uff0c\\u3002\\uff01\\uff1f\\uff1a\\uff1b\\uff08\\uff09\\u300c\\u300d' +
    '\\u300e\\u300f\\u300a\\u300b\\u3008\\u3009\\u2026\\uff5e\\u30fb' +
    ']', 'g');
  // charset="latin" 專用：只留英文字母、數字、空格、斜號
  // （登機牌 TO/VIA 的 "LCK/" 寫法要保留斜號；該產品字模只有英數，中文會缺字）
  var LATIN_DISALLOWED_RE = /[^A-Za-z0-9 /]/g;
  // charset="alpha" 專用：只留英文字母（登機牌 To/From 機場代碼欄）
  // 機場代碼只有字母，數字／符號／空格／中文一律不收；小寫由 _clean 轉大寫
  var ALPHA_DISALLOWED_RE = /[^A-Za-z]/g;
  // charset="digits" 專用：只留 0-9（登機牌航站樓號欄）
  var DIGITS_DISALLOWED_RE = /[^0-9]/g;

  /**
   * 核心清洗。
   * @param {string} v
   * @param {string} [charset] 'latin' = 只留英文字母及數字；'alpha' = 只留英文字母；'digits' = 只留數字；其餘 = 全白名單
   * @param {boolean} trim true = 去首尾空白（提交／失焦時）；false = 保留（打字中）
   */
  function _clean(v, charset, trim) {
    var norm = String(v || '').normalize('NFKC');
    var noApos = norm.replace(APOSTROPHE_RE, '');
    var kept = noApos.replace(
      charset === 'digits' ? DIGITS_DISALLOWED_RE
        : charset === 'alpha' ? ALPHA_DISALLOWED_RE
          : charset === 'latin' ? LATIN_DISALLOWED_RE : DISALLOWED_RE, '');
    var spaced = kept.replace(/\s+/g, ' ');
    return {
      value: (trim ? spaced.trim() : spaced).toUpperCase(),
      hadApostrophe: noApos.length !== norm.length,
      hadOther: kept.replace(/\s/g, '').length !== noApos.replace(/\s/g, '').length
    };
  }

  /**
   * 清洗客戶輸入（提交口徑：去首尾空白），並回報被移除的內容類型（供提示說明原因）。
   * @param {string} v 原始輸入
   * @param {string} [charset] 'latin' = 只留英文字母及數字；'alpha' = 只留英文字母；其餘 = 全白名單
   * @returns {{value: string, hadApostrophe: boolean, hadOther: boolean}}
   */
  function clean(v, charset) {
    return _clean(v, charset, true);
  }

  /**
   * 打字中的清洗：規則同 clean，但**保留首尾空白**。
   * 否則客戶打 "KNIT LOVER" 時，打完 KNIT 按空格會被即時 trim 掉，
   * 下一個字母直接黏上去變成 "KNITL…"，多字文案根本打不出來。
   */
  function cleanLive(v, charset) {
    return _clean(v, charset, false);
  }

  /**
   * 輸入框下方提示（繁體中文）。
   * @param {number} len 目前字數
   * @param {number} max 上限
   * @param {{hadApostrophe: boolean, hadOther: boolean}|null} result clean() 的回傳值
   * @param {boolean} allowCjk 該欄位是否允許中文
   * @param {string} [charset] 模板宣告的字元集
   */
  function hint(len, max, result, allowCjk, charset) {
    var head = len + ' / ' + max + ' 個字';
    if (result && result.hadApostrophe) return head + ' · 撇號（\'）線條太幼，織不出來，已自動移除';
    if (result && result.hadOther) {
      if (charset === 'digits') return head + ' · 此欄只可輸入數字（0-9）';
      if (charset === 'alpha') return head + ' · 此欄只可輸入英文字母（A-Z），其他字元已自動移除';
      return charset === 'latin'
        ? head + ' · 此款只可織英文字母及數字'
        : head + ' · 部分符號織不出來，已自動移除';
    }
    if (charset === 'digits') return head + ' · 只可輸入數字（0-9）';
    if (charset === 'alpha') return head + ' · 只可輸入英文字母（A-Z），小寫會自動轉大寫';
    if (charset === 'latin') return head + ' · 只可輸入英文字母、數字及斜號（/）';
    return allowCjk
      ? head + ' · 可輸入中文、英文、數字及常用標點'
      : head + ' · 英文字母會自動轉為大寫（針織字模只有大寫）';
  }

  /** 該事件是否正處於輸入法合成中（IME 未上屏）。 */
  function isComposing(e) {
    return !!(e && (e.isComposing === true || e.keyCode === 229));
  }

  /**
   * 綁定文字輸入框：清洗 + 字數／提示 + 延遲預覽，且**不干擾輸入法合成**。
   *
   * @param {HTMLInputElement} input
   * @param {Object} opts
   * @param {string} [opts.charset]   'latin' 只留英數；其餘走全白名單
   * @param {number} [opts.maxlen]    字數上限（0 = 不限）
   * @param {Function} [opts.onHint]  (len, result|null) => void，更新字數與提示
   * @param {Function} [opts.onInput] 有效輸入後回調（打字中不會被合成內容觸發）
   */
  function bindText(input, opts) {
    if (!input) return;
    opts = opts || {};
    var charset = opts.charset;
    var maxlen = opts.maxlen || 0;
    var onHint = opts.onHint;
    var onInput = opts.onInput;

    function notifyHint(result) {
      if (onHint) onHint(input.value.length, result);
    }

    /** 套用清洗結果；commit=true 時一併去首尾空白（失焦／上屏完成）。 */
    function apply(commit) {
      var r = commit ? clean(input.value, charset) : cleanLive(input.value, charset);
      var v = maxlen ? r.value.slice(0, maxlen) : r.value;
      // 值沒變就不寫回：避免每次按鍵都把游標彈到結尾（客戶中途改字會被搞亂）
      if (v !== input.value) input.value = v;
      notifyHint(r);
      return r;
    }

    function onCompositionStart() {
      input._lkComposing = true;
      notifyHint(null);           // 合成中：只更新字數，不碰 value
    }

    function onCompositionEnd() {
      input._lkComposing = false;
      apply(false);               // 上屏後清洗一次（轉大寫、去不可織字元）
      if (onInput) onInput();
    }

    function onInputEvent(e) {
      // 關鍵：合成期間與其觸發的 input 事件一律不改寫 value，否則輸入法緩衝被清空
      if (input._lkComposing || isComposing(e)) { notifyHint(null); return; }
      apply(false);
      if (onInput) onInput();
    }

    function onCommitEvent() { apply(true); }

    // 重複綁定時先解掉舊監聽，避免切換產品後 handler 疊加、預覽被多次觸發
    if (input._lkHandlers) {
      Object.keys(input._lkHandlers).forEach(function (k) {
        input.removeEventListener(k, input._lkHandlers[k]);
      });
    }
    input._lkHandlers = {
      compositionstart: onCompositionStart,
      compositionend: onCompositionEnd,
      input: onInputEvent,
      // 失焦／變更時做一次提交口徑清洗：把打字期間保留的首尾空白收掉
      blur: onCommitEvent,
      change: onCommitEvent
    };
    Object.keys(input._lkHandlers).forEach(function (k) {
      input.addEventListener(k, input._lkHandlers[k]);
    });

    notifyHint(null);
  }

  window.LKText = {
    clean: clean,
    cleanLive: cleanLive,
    hint: hint,
    isComposing: isComposing,
    bindText: bindText
  };
})();
