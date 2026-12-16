/* Dashboard job-application form filler.
 * Injected into the application page via webContents.executeJavaScript(fileContents).
 * Defines (idempotently): window.__dashFill(input) -> Promise<FillReport>,
 *                         window.__dashState()     -> PageState,
 *                         window.__dashFillVersion.
 * Contract: server/apply/types.ts. Never submits, never touches captchas, never sets files, skips passwords.
 */
(function () {
  "use strict";
  var VERSION = 1;
  window.__dashFillVersion = VERSION;

  // ===================================================================== helpers
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  function winOf(el) { return (el && el.ownerDocument && el.ownerDocument.defaultView) || window; }
  function clean(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); }
  function norm(s) { return clean(s).toLowerCase().replace(/[’‘`]/g, "'").replace(/[*✱]/g, " ").replace(/\s+/g, " ").trim(); }
  function alnum(s) { return norm(s).replace(/[^a-z0-9]+/g, ""); }
  function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function uniq(a) { var o = []; a.forEach(function (x) { if (x && o.indexOf(x) < 0) o.push(x); }); return o; }
  function up(n) { return n.parentElement || (n.getRootNode && n.getRootNode().host) || null; }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function stripLabel(s) {
    return clean(String(s).replace(/\(\s*(required|optional)\s*\)/ig, " ").replace(/[*✱]+/g, " ").replace(/\s+required\s*$/i, " ")).slice(0, 300);
  }

  var scopeEl = null;       // LinkedIn Easy Apply: restrict to the open modal
  var rootsCache = null;
  var counter = 0;

  function inScope(el) {
    if (!scopeEl) return true;
    for (var n = el; n; n = up(n)) if (n === scopeEl) return true;
    return false;
  }

  /** Document + every open shadow root + every same-origin iframe document. */
  function getRoots(fresh) {
    if (rootsCache && !fresh) return rootsCache;
    var out = [], seen = new Set();
    (function walk(root) {
      if (!root || seen.has(root)) return;
      seen.add(root); out.push(root);
      var all;
      try { all = root.querySelectorAll("*"); } catch (e) { return; }
      for (var i = 0; i < all.length; i++) {
        var n = all[i];
        if (n.shadowRoot) walk(n.shadowRoot);
        if (n.tagName === "IFRAME" || n.tagName === "FRAME") {
          try { var d = n.contentDocument; if (d && d.documentElement) walk(d); } catch (e) { /* cross-origin */ }
        }
      }
    })(document);
    rootsCache = out;
    return out;
  }
  function qAll(sel) {
    var out = [];
    getRoots().forEach(function (r) {
      try { var l = r.querySelectorAll(sel); for (var i = 0; i < l.length; i++) if (inScope(l[i])) out.push(l[i]); } catch (e) { /* ignore */ }
    });
    return out;
  }

  function visible(el) {
    try {
      if (!el || !el.getBoundingClientRect) return false;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      if (r.right <= 0 && r.left < -100) return false;           // parked off-screen (honeypot style)
      var W = winOf(el);
      var cs = W.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      for (var n = el, i = 0; n && n.nodeType === 1 && i < 40; n = up(n), i++) {
        var s = W.getComputedStyle(n);
        if (s.display === "none" || parseFloat(s.opacity) === 0 || s.visibility === "hidden") return false;
      }
      return true;
    } catch (e) { return false; }
  }
  /** Radios/checkboxes/files are often visually hidden behind a styled label. */
  function ctrlVisible(el) {
    if (visible(el)) return true;
    var lab = null;
    try {
      if (el.id) lab = el.getRootNode().querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (!lab) lab = el.closest("label");
    } catch (e) { /* ignore */ }
    return visible(lab) || visible(up(el));
  }

  // ---------------------------------------------------------------- DOM events/setters
  function fire(el, type, data) {
    var W = winOf(el), ev;
    try {
      if (type === "input" && W.InputEvent) ev = new W.InputEvent("input", { bubbles: true, cancelable: true, data: data == null ? null : String(data), inputType: "insertText" });
      else ev = new W.Event(type, { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
    } catch (e) { /* ignore */ }
  }
  function nativeSet(el, v) {
    var W = winOf(el);
    var proto = el.tagName === "SELECT" ? W.HTMLSelectElement.prototype : el.tagName === "TEXTAREA" ? W.HTMLTextAreaElement.prototype : W.HTMLInputElement.prototype;
    var d = Object.getOwnPropertyDescriptor(proto, "value");
    if (d && d.set) d.set.call(el, v); else el.value = v;
  }
  function blur(el) {
    try { el.dispatchEvent(new (winOf(el).FocusEvent)("focusout", { bubbles: true })); } catch (e) { /* ignore */ }
    fire(el, "blur"); try { el.blur(); } catch (e) { /* ignore */ }
  }
  function setText(el, v) {
    try { el.focus(); } catch (e) { /* ignore */ }
    nativeSet(el, v);
    fire(el, "input", v); fire(el, "change"); blur(el);
  }
  function setEditable(el, v) {
    try { el.focus(); } catch (e) { /* ignore */ }
    var ok = false;
    try {
      var d = el.ownerDocument;
      d.execCommand("selectAll", false, null);
      ok = d.execCommand("insertText", false, v);
    } catch (e) { ok = false; }
    if (!ok || !clean(el.textContent)) { el.textContent = v; fire(el, "input", v); }
    fire(el, "change"); blur(el);
  }
  function mouse(el, types) {
    var W = winOf(el);
    types.forEach(function (t) {
      try {
        var C = /^pointer/.test(t) && W.PointerEvent ? W.PointerEvent : W.MouseEvent;
        el.dispatchEvent(new C(t, { bubbles: true, cancelable: true, view: W, button: 0, buttons: /down$/.test(t) ? 1 : 0 }));
      } catch (e) { /* ignore */ }
    });
  }
  function realClick(el) {
    try { el.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ }
    mouse(el, ["pointerdown", "mousedown", "pointerup", "mouseup"]);
    try { el.click(); } catch (e) { mouse(el, ["click"]); }
  }
  function key(el, k) {
    var W = winOf(el);
    ["keydown", "keyup"].forEach(function (t) {
      try { el.dispatchEvent(new W.KeyboardEvent(t, { key: k, bubbles: true, cancelable: true })); } catch (e) { /* ignore */ }
    });
  }
  function typeInto(input, text) {
    try { input.focus(); } catch (e) { /* ignore */ }
    if (text) key(input, text.slice(-1));
    nativeSet(input, text);
    fire(input, "input", text);
  }
  async function waitFor(fn, timeout, step) {
    var end = Date.now() + timeout, v;
    for (;;) {
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() >= end) return v;
      await sleep(step || 100);
    }
  }

  // ===================================================================== labels
  function labelText(n) {
    try {
      var c = n.cloneNode(true);
      c.querySelectorAll("input,select,textarea,script,style,option,svg,[role=listbox]").forEach(function (x) { x.remove(); });
      c.querySelectorAll("div,p,br,li,legend,label,h1,h2,h3,h4,h5,h6").forEach(function (x) { x.insertAdjacentText("beforeend", " "); });
      return clean(c.textContent);
    } catch (e) { return ""; }
  }
  function byIds(el, attr) {
    var ids = (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean), root = el.getRootNode(), out = [];
    ids.forEach(function (id) {
      var n = null;
      try { n = root.getElementById ? root.getElementById(id) : root.querySelector("#" + CSS.escape(id)); } catch (e) { /* ignore */ }
      if (!n) { try { n = el.ownerDocument.getElementById(id); } catch (e) { /* ignore */ } }
      if (n) out.push(labelText(n));
    });
    return clean(out.join(" "));
  }
  /** aria-labelledby > label[for] > wrapping label > aria-label */
  function ownLabel(el) {
    var t = byIds(el, "aria-labelledby");
    if (t) return t;
    if (el.id) {
      var ls = [];
      try { ls = el.getRootNode().querySelectorAll('label[for="' + CSS.escape(el.id) + '"]'); } catch (e) { /* ignore */ }
      t = clean(Array.prototype.map.call(ls, labelText).join(" "));
      if (t) return t;
    }
    var w = el.closest && el.closest("label");
    if (w) { t = labelText(w); if (t) return t; }
    return clean(el.getAttribute("aria-label"));
  }
  function humanize(s) { return clean(String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-\[\]\.]+/g, " ")); }

  var Q_SELS = ["legend", ".application-label", "[class*='label' i]", "label", "h1,h2,h3,h4,h5,h6", "[class*='title' i]", "[class*='heading' i]", "p", "strong", "span"];
  var ALLEL = new Set();   // every control the current pass will consider

  function controlsOutside(node, gset) {
    var cs = node.querySelectorAll("input,select,textarea,[role=combobox],[contenteditable],button");
    for (var i = 0; i < cs.length; i++) if (ALLEL.has(cs[i]) && gset.indexOf(cs[i]) < 0) return true;
    return false;
  }
  function questionIn(node, gset) {
    for (var s = 0; s < Q_SELS.length; s++) {
      var cands;
      try { cands = node.querySelectorAll(Q_SELS[s]); } catch (e) { continue; }
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (c.querySelector("input,select,textarea,button")) continue;
        var lab = c.closest("label");
        if (lab && gset.some(function (m) { return lab.contains(m); })) continue;
        if (c.tagName === "LABEL" && gset.length > 1 && gset.some(function (m) { return m.id && c.htmlFor === m.id; })) continue;
        var t = stripLabel(labelText(c));
        if (t.length > 1 && t.length <= 400) return { text: labelText(c), container: node };
      }
    }
    return null;
  }
  /** Nearest question text for a control/group: walk up containers, then preceding siblings. */
  function findQuestion(el, gset) {
    var node = up(el), depth = 0;
    while (node && depth < 6 && node.nodeType === 1) {
      if (controlsOutside(node, gset)) break;
      var q = questionIn(node, gset);
      if (q) return q;
      node = up(node); depth++;
    }
    var n = el;
    for (var d = 0; n && d < 4; d++, n = up(n)) {
      var sib = n.previousElementSibling;
      for (var h = 0; sib && h < 2; h++, sib = sib.previousElementSibling) {
        if (sib.querySelector && sib.querySelector("input,select,textarea")) break;
        var t = labelText(sib);
        if (stripLabel(t).length > 1 && t.length <= 300) return { text: t, container: up(n) };
      }
    }
    return null;
  }

  function describe(f) {
    var first = f.els[0], raw = "", container = null;
    if (f.kind === "radio" || f.kind === "checkgroup" || f.kind === "btngroup") {
      var fs = first.closest("fieldset"), lg = fs && fs.querySelector("legend");
      if (lg) raw = labelText(lg);
      if (!raw) {
        var rg = first.closest("[role=radiogroup],[role=group]");
        if (rg) raw = byIds(rg, "aria-labelledby") || clean(rg.getAttribute("aria-label"));
      }
      if (!raw) { var q = findQuestion(first, f.els); if (q) { raw = q.text; container = q.container; } }
    } else {
      raw = ownLabel(first);
      if (!raw) { var q2 = findQuestion(first, f.els); if (q2) { raw = q2.text; container = q2.container; } }
    }
    if (!raw) raw = clean(first.getAttribute("placeholder")) || humanize(first.getAttribute("name") || first.id);
    f.raw = raw;
    f.label = stripLabel(raw);
    f.container = container || first.closest(".field,.application-question,.form-group,fieldset,[class*='fieldEntry'],[class*='field-entry']") || up(first);
    var hint = [byIds(first, "aria-describedby"), first.getAttribute("placeholder"), first.getAttribute("name"), first.id,
      first.type === "email" ? "email" : first.type === "tel" ? "phone" : ""].join(" ");
    f.hint = norm(humanize(hint));
    f.q = norm(f.label);
    f.required = f.els.some(function (e) { return e.required || e.getAttribute("aria-required") === "true"; }) ||
      /[*✱]|\(\s*required\s*\)|\brequired\b/i.test(raw) ||
      !!(f.container && ((f.container.className && /\brequired\b/.test(String(f.container.className))) ||
        (f.container.querySelector && f.container.querySelector(".asterisk,.required,abbr[title*='required' i],[data-required='true']"))));
  }

  // ===================================================================== discovery
  var HONEY = /honey|ohnohoney|nobots?\b|bot-?field|\bhp[_-]|[_-]hp\b|spam.?trap/i;
  function isHoneypot(el) {
    if (HONEY.test((el.name || "") + " " + (el.id || "") + " " + (el.className && el.className.baseVal === undefined ? el.className : ""))) return true;
    for (var n = el, i = 0; n && n.nodeType === 1 && i < 5; n = up(n), i++) if (n.getAttribute("aria-hidden") === "true" && !n.classList.contains("select__input-container")) return true;
    return false;
  }
  function isComboInput(el) {
    return el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox" ||
      (/list|both/.test(el.getAttribute("aria-autocomplete") || "") && !!(el.getAttribute("aria-controls") || el.getAttribute("aria-owns"))) ||
      !!(el.closest && el.closest(".select__control"));
  }
  var YN = /^(yes|no)$/;

  function discover(done) {
    var els = qAll("input,textarea,select,[contenteditable],[role=combobox],[aria-haspopup=listbox],[role=radiogroup],button,[role=button]");
    var fields = [], groups = [], consumed = new Set(), ynParents = new Set();
    function group(kind, el) {
      var name = el.name || "";
      var g = name && groups.filter(function (x) { return x.kind === kind && x.name === name && x.root === el.getRootNode() && x.form === el.form; })[0];
      if (!g) { g = { kind: kind, name: name, root: el.getRootNode(), form: el.form, els: [] }; groups.push(g); }
      g.els.push(el);
    }
    els.forEach(function (el) {
      try {
        if (done.has(el) || consumed.has(el)) return;
        var tag = el.tagName, type = (el.getAttribute("type") || "text").toLowerCase(), role = el.getAttribute("role");
        if (tag === "INPUT") {
          if (/^(hidden|submit|button|image|reset|password|search|range|color)$/.test(type)) return;
          if (el.disabled) return;
          // Passwords and one-time codes are always left for the applicant, whatever the input type says.
          if (/passw|passwd|\bpwd\b|one-time-code|\botp\b|verification.?code|security.?(answer|question)/i.test([el.name, el.id, el.getAttribute("autocomplete"), el.getAttribute("aria-label"), el.getAttribute("placeholder")].join(" "))) return;
          if (type === "file") { if (ctrlVisible(el)) fields.push({ kind: "file", els: [el] }); return; }
          if (isHoneypot(el)) return;
          if (type === "radio") { if (ctrlVisible(el)) group("radio", el); return; }
          if (type === "checkbox") { if (ctrlVisible(el)) group("checkbox", el); return; }
          if (!visible(el)) return;
          if (isComboInput(el)) fields.push({ kind: "combobox", els: [el] });
          else if (!el.readOnly) fields.push({ kind: "text", els: [el] });
        } else if (tag === "TEXTAREA") {
          if (!el.disabled && !el.readOnly && visible(el) && !isHoneypot(el)) fields.push({ kind: "textarea", els: [el] });
        } else if (tag === "SELECT") {
          if (!el.disabled && visible(el) && !isHoneypot(el)) fields.push({ kind: "select", els: [el] });
        } else if (role === "radiogroup") {
          var rs = Array.prototype.slice.call(el.querySelectorAll("[role=radio]"));
          if (rs.length && !el.querySelector("input[type=radio]") && visible(el)) { rs.forEach(function (r) { consumed.add(r); }); fields.push({ kind: "btngroup", els: rs }); }
        } else if (role === "combobox" || el.getAttribute("aria-haspopup") === "listbox") {
          if (!visible(el) || el.getAttribute("aria-disabled") === "true" || el.disabled) return;
          var inner = el.querySelectorAll ? el.querySelectorAll("input") : [];
          Array.prototype.forEach.call(inner, function (i) { consumed.add(i); });
          fields.push({ kind: "combobox", els: [el] });
        } else if (el.isContentEditable && el.hasAttribute("contenteditable") && !(el.parentElement && el.parentElement.isContentEditable) && !el.closest("[role=combobox]")) {
          if (visible(el) && !el.hasAttribute("data-dash-skip")) fields.push({ kind: "contenteditable", els: [el] });
        } else if (tag === "BUTTON" || role === "button") {
          // Ashby-style Yes/No button pairs
          if (!YN.test(norm(el.textContent)) || !visible(el)) return;
          var p = up(el);
          if (!p || ynParents.has(p)) return;
          var bs = Array.prototype.filter.call(p.children, function (c) { return (c.tagName === "BUTTON" || c.getAttribute("role") === "button") && YN.test(norm(c.textContent)); });
          if (bs.length === 2 && norm(bs[0].textContent) !== norm(bs[1].textContent)) { ynParents.add(p); fields.push({ kind: "btngroup", els: bs }); }
        }
      } catch (e) { /* skip element */ }
    });
    groups.forEach(function (g) {
      fields.push({ kind: g.kind === "radio" ? "radio" : g.els.length > 1 ? "checkgroup" : "checkbox", els: g.els });
    });
    ALLEL = new Set();
    fields.forEach(function (f) { f.els.forEach(function (e) { ALLEL.add(e); }); });
    fields.forEach(function (f) { try { describe(f); } catch (e) { f.label = f.label || ""; f.q = f.q || ""; f.hint = f.hint || ""; } });
    return fields;
  }

  // ===================================================================== profile rules
  var DECLINE = /decline|prefer not|don.?t wish|do not wish|not to (say|answer|disclose)|choose not/i;
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var STATES = "AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,DC:District of Columbia,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming".split(",");

  function monthIdx(m) { var s = norm(m).slice(0, 3); for (var i = 0; i < 12; i++) if (MONTHS[i].toLowerCase().slice(0, 3) === s) return i + 1; var n = parseInt(m, 10); return n >= 1 && n <= 12 ? n : 5; }
  function stateAlts(st) {
    var out = [st];
    STATES.forEach(function (p) { var a = p.split(":"); if (a[0].toLowerCase() === norm(st) || a[1].toLowerCase() === norm(st)) out.push(a[0], a[1]); });
    return uniq(out);
  }
  function degreeAlts(d) {
    var out = [d];
    if (/bachelor/i.test(d)) out.push("Bachelor's Degree", "Bachelor's", "Bachelors", "Bachelor", "BS", "B.S.", "Undergraduate");
    else if (/master/i.test(d)) out.push("Master's Degree", "Master's", "Masters", "Master", "MS", "M.S.");
    else if (/associate/i.test(d)) out.push("Associate's Degree", "Associate's", "Associate");
    else if (/ph\.?d|doctor/i.test(d)) out.push("Doctorate", "PhD", "Ph.D.", "Doctoral");
    return out;
  }
  function eeo(v) {
    if (!v) return undefined;
    return /^(decline|prefer not.*|n\/?a)$/i.test(clean(v)) ? { decline: true } : v;
  }
  /** Sponsorship: true = answer "Yes". Handles negated phrasings ("Will you NOT require...", "authorized ... without sponsorship"). */
  function sponsorAnswer(P, q) {
    var s = q.replace(/\([^)]*\)/g, " ").replace(/\bif (you|so|yes|no|applicable)\b.*$/, " ");
    var neg = /\b(will|do|does|would|are|can|could) (you|i) not\b|\bnot (require|need|be (required|in need))|\bno need\b|\bwithout\b.{0,40}\b(sponsor|visa)|\bdon't (require|need)|\bdo not (require|need)/.test(s);
    var yes = neg ? !P.needsSponsorship : P.needsSponsorship;
    if (neg && /authori[sz]ed|eligible|legally|able to work/.test(s)) yes = P.workAuthorizedUS && !P.needsSponsorship;
    return yes;
  }
  function gradRes(P, c) {
    var m = P.education.gradMonth, y = P.education.gradYear, mi = monthIdx(m), mm = pad(mi), q = c.q, el = c.f.els[0];
    var monthOnly = /month/.test(q) && !/year/.test(q), yearOnly = /year/.test(q) && !/month/.test(q);
    var alts = monthOnly ? [m, mm, String(mi)] : yearOnly ? [y] : [m + " " + y, m + ", " + y, mm + "/" + y, mm + "/01/" + y, y + "-" + mm, y, m];
    var type = (el.getAttribute && el.getAttribute("type")) || "", ph = (el.getAttribute && (el.getAttribute("placeholder") || "")) || "", text;
    if (type === "date") text = y + "-" + mm + "-01";
    else if (type === "month") text = y + "-" + mm;
    else if (/mm\s*[\/-]\s*dd/i.test(ph)) text = mm + "/01/" + y;
    else if (/mm\s*[\/-]\s*yy/i.test(ph)) text = mm + "/" + y;
    else if (/yyyy\s*-\s*mm/i.test(ph)) text = y + "-" + mm;
    else text = monthOnly ? m : yearOnly ? y : m + " " + y;
    return { alts: alts, text: text };
  }
  function locRes(P) {
    var a = P.address, cs = a.city + ", " + a.state;
    return { alts: [cs, cs + ", " + a.country, a.city + ", " + (stateAlts(a.state)[1] || a.state), a.city], text: cs, query: a.city, loc: true };
  }

  function R(re, fn) { return { re: re, fn: fn }; }
  // Ordered: first rule whose regex matches the question (then, in a second pass, the name/id/placeholder hint) and yields a value wins.
  var RULES = [
    R(/sponsor|\bvisa\b|immigration/, function (P, c) { return sponsorAnswer(P, c.q); }),
    R(/authori[sz]ed to work|authori[sz]ation to work|legally (authori|eligible|able|permitted|entitled)|eligible to work|work authori[sz]ation|right to work|permission to work|work (legally )?in the (u\.?s\.?|united states)/, function (P) { return P.workAuthorizedUS; }),
    R(/(at least|over|older than|above) 18|18 years|18\+|legal age|age of (majority|18)|are you 18/, function (P) { return P.over18; }),
    R(/relocat/, function (P) { return P.willingToRelocate; }),
    R(/(ever|previously|formerly|currently|before)\b.{0,20}\b(employed|worked|work|interned)\b.{0,15}\b(by|for|at|with)\b|former (employee|intern)|current (employee|intern) (of|at)|are you (a|an) (current|former)/, function () { return false; }),
    R(/relative|family member|related to|conflicts? of interest|spouse|household member/, function () { return false; }),
    R(/non.?compet|non.?solicit|restrictive covenant/, function () { return false; }),
    // EEO / voluntary self-identification
    R(/sexual orientation|lgbt/, function () { return { decline: true }; }),
    R(/transgender|trans(gender)? (status|experience)/, function () { return { decline: true }; }),
    R(/hispanic|latin[oax]/, function (P) { return eeo(P.eeo.hispanic); }),
    R(/\brace\b|racial|ethnic/, function (P) { return eeo(P.eeo.race); }),
    R(/\bgender\b|\bsex\b/, function (P) { return eeo(P.eeo.gender); }),
    R(/veteran|military|armed forces/, function (P) { return eeo(P.eeo.veteran); }),
    R(/disabilit/, function (P) { return eeo(P.eeo.disability); }),
    R(/pronoun/, function (P) { return P.pronouns; }),
    // identity / contact
    R(/preferred (first )?name|nickname|goes by|what should we call/, function (P) { return P.preferredName || P.firstName; }),
    R(/(last|family|sur) ?name|lastname/, function (P) { return P.lastName; }),
    R(/(first|given|fore) ?name|firstname/, function (P) { return P.firstName; }),
    R(/^(your |full |legal |candidate |applicant )*name$|\bfull name\b|\blegal name\b|\byour name\b/, function (P) { return P.firstName + " " + P.lastName; }),
    R(/e-?mail/, function (P) { return P.email; }),
    R(/country code|calling code|dial(ing)? code|phone country/, function (P, c) {
      var k = c.f.kind; return { alts: ["United States", "United States of America", "+1", "US", "USA"], text: k === "text" ? "+1" : "United States" };
    }),
    R(/phone (device )?type|type of phone/, function () { return ["Mobile", "Cell", "Cell Phone", "Mobile Phone"]; }),
    R(/phone|mobile|\bcell\b|telephone/, function (P) { return P.phone; }),
    R(/linked.?in/, function (P) { return P.links.linkedin; }),
    R(/github/, function (P) { return P.links.github; }),
    R(/portfolio|personal (web)?site|website|web site|\burl\b|blog|other (web)?site|link to (your )?(work|site)/, function (P) { return P.links.website || P.links.github; }),
    R(/^(your |current |home |present |candidate )?(location|city)( \(city\))?$|^location\b|\blocation \(?city|current (city|location)|where (are|do) you (currently )?(located|based|live|reside)|city.{0,5}state|city of residence|place of residence|\bresidence\b/, function (P) { return locRes(P); }),
    R(/street|address (line )?(1|one)\b|^address$|mailing address|home address|address line/, function (P) { return P.address.line1; }),
    R(/\bzip\b|postal/, function (P) { return P.address.zip; }),
    R(/\bcity\b|\btown\b/, function (P) { return P.address.city; }),
    R(/\bstate\b|province/, function (P) { return stateAlts(P.address.state); }),
    R(/\bcountry\b/, function (P) { var c = P.address.country; return /^(us|usa|united states.*)$/i.test(c) ? ["United States", "United States of America", "USA", "US"] : [c]; }),
    // work
    R(/current (company|employer|organi[sz]ation)|present employer|most recent (company|employer)|employer name|company name|^employer$|^company$|^organi[sz]ation$/, function (P) { return P.currentEmployer; }),
    R(/current (job )?title|current position|present title|most recent (job )?title|job title|^position$/, function (P) { return P.currentTitle; }),
    // education
    R(/\bgpa\b|grade point/, function (P) { return P.education.gpa; }),
    R(/graduat|grad date|expected (completion|degree)|completion date|class year|end date.*(school|education|degree)/, gradRes),
    R(/(start|begin|enroll)\w*.{0,20}(school|college|university|education|degree)|enrol+ment (date|start)/, function (P) { return P.education.startMonthYear; }),
    R(/\bmajor\b|discipline|field of study|area of study|concentration|course of study/, function (P) { return P.education.major; }),
    R(/\bminor\b/, function (P) { return P.education.minor; }),
    R(/\bdegree\b|level of education|education level|highest (level|education)/, function (P) { return degreeAlts(P.education.degree); }),
    R(/school|universit|college|institution/, function (P, c) { return /high school|secondary/.test(c.q) ? undefined : P.education.school; }),
    // misc
    R(/how did you (hear|find|learn)|where did you (hear|find|learn)|how (do|did) you know|referral source|source of (application|referral)|hear about/, function (P) { return [P.howDidYouHear, "Other"]; })
  ];

  function normRes(v) {
    if (v == null || v === "") return null;
    if (v === true) return { alts: ["Yes", "True"], yn: true };
    if (v === false) return { alts: ["No", "False"], yn: true };
    if (typeof v === "string") return clean(v) ? { alts: [clean(v)] } : null;
    if (Array.isArray(v)) { v = v.filter(Boolean); return v.length ? { alts: v } : null; }
    if (v.decline) return { decline: true, alts: ["Prefer not to say"] };
    return v.alts && v.alts.length ? v : null;
  }
  function profileRes(f, P) {
    var ctx = { f: f, q: f.q };
    for (var pass = 0; pass < 2; pass++) {
      var text = pass === 0 ? f.q : f.hint;
      if (!text) continue;
      for (var i = 0; i < RULES.length; i++) {
        if (!RULES[i].re.test(text)) continue;
        var r;
        try { r = normRes(RULES[i].fn(P, ctx)); } catch (e) { r = null; }
        if (r) return r;
      }
    }
    return null;
  }
  function resolve(f, run) {
    var a = run.answers[alnum(f.label)];
    if (a == null) a = run.answers[alnum(f.raw)];
    if (a != null && clean(a)) return { alts: [String(a)], text: String(a), answer: true };
    if (/cover letter/i.test(f.label) && (f.kind === "textarea" || f.kind === "contenteditable") && run.input.coverLetterText) {
      return { alts: [run.input.coverLetterText], text: run.input.coverLetterText, answer: true };
    }
    if (f.kind === "textarea" || f.kind === "contenteditable") {
      // long free-text boxes only get profile data when the rule is clearly a contact/URL style field; avoid stuffing essays
      var r = profileRes(f, run.P);
      return r && !r.yn && !r.decline && f.q.length < 80 ? r : null;
    }
    return profileRes(f, run.P);
  }

  // ===================================================================== option handling
  function isPlaceholderOpt(o) { return o.value === "" || /^(select|choose|please select|-+|—+|\.{3})/i.test(o.text) || !o.text; }
  function pickOption(opts, res) {
    opts = opts.filter(function (o) { return o.text && !o.placeholder; });
    if (res.decline) return opts.filter(function (o) { return DECLINE.test(o.text); })[0] || null;
    for (var i = 0; i < res.alts.length; i++) {
      var a = norm(res.alts[i]);
      if (!a) continue;
      var ex = opts.filter(function (o) { return norm(o.text) === a; })[0];
      if (ex) return ex;
      var sw = new RegExp("^" + esc(a) + "(?![a-z0-9])");
      var st = opts.filter(function (o) { return sw.test(norm(o.text)); })[0];
      if (st) return st;
      if (!res.yn) {
        var inc = new RegExp("(^|[^a-z0-9])" + esc(a) + "([^a-z0-9]|$)");
        var m = opts.filter(function (o) { return inc.test(norm(o.text)); })[0];
        if (m) return m;
      }
    }
    return null;
  }
  function optionText(el) {
    if (el.tagName === "INPUT") {
      var t = ownLabel(el);
      if (t) return stripLabel(t);
      var sib = el.nextSibling;
      while (sib && !clean(sib.textContent)) sib = sib.nextSibling;
      return stripLabel((sib && sib.textContent) || el.value);
    }
    return stripLabel(clean(el.getAttribute("aria-label")) || el.textContent);
  }
  function selectOpts(el) {
    return Array.prototype.map.call(el.options, function (o) {
      var x = { el: o, text: clean(o.textContent), value: o.value };
      x.placeholder = isPlaceholderOpt(x);
      return x;
    });
  }
  function groupOpts(f) { return f.els.map(function (e) { return { el: e, text: optionText(e), value: e.value }; }); }
  function texts(opts) { return uniq(opts.filter(function (o) { return o.text && !o.placeholder; }).map(function (o) { return o.text; })).slice(0, 40); }

  // ----- "is it already answered?" (never overwrite real values)
  function isFilled(f) {
    var el = f.els[0];
    switch (f.kind) {
      case "text": case "textarea": { var v = clean(el.value); return !!v && !/^\+?1?$/.test(v); }
      case "contenteditable": return !!clean(el.textContent);
      case "select": { var o = el.options[el.selectedIndex]; return !!o && !isPlaceholderOpt({ value: o.value, text: clean(o.textContent) }); }
      case "radio": case "checkgroup": case "checkbox": return f.els.some(function (e) { return e.checked; });
      case "btngroup": return f.els.some(function (e) {
        return e.getAttribute("aria-pressed") === "true" || e.getAttribute("aria-checked") === "true" ||
          /(^|[\s_-])(active|selected|checked|pressed)([\s_-]|$)/i.test(String(e.className || ""));
      });
      case "combobox": {
        var ctrl = (el.closest && el.closest(".select__control,[class*='-control']")) || up(el) || el;
        var sv = ctrl.querySelector && ctrl.querySelector("[class*='single-value'],[class*='singleValue'],[class*='multi-value']");
        if (sv && clean(sv.textContent) && sv.style.display !== "none") return true;
        if (el.tagName === "INPUT") return !!clean(el.value);
        var t = clean(el.textContent);
        return !!t && !/^(select|choose|please|--|—)/i.test(t);
      }
    }
    return false;
  }

  // ===================================================================== custom comboboxes
  var OPT_SEL = "[role='option'],.select__option,[class*='__option'],[id*='-option-'],.dropdown-results li,.pac-item,ul[role='listbox']>li";
  function comboOptions(f) {
    var el = f.els[0], roots = uniq([el.getRootNode(), el.ownerDocument, document]), scopes = roots;
    var id = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
    if (id) {
      for (var i = 0; i < roots.length; i++) {
        var lb = null;
        try { lb = roots[i].getElementById ? roots[i].getElementById(id) : null; } catch (e) { /* ignore */ }
        if (lb && lb.querySelector(OPT_SEL)) { scopes = [lb]; break; }
      }
    }
    var list = [];
    scopes.forEach(function (s) {
      try { Array.prototype.forEach.call(s.querySelectorAll(OPT_SEL), function (n) { if (list.indexOf(n) < 0 && visible(n) && !n.closest("select") && n.getAttribute("aria-disabled") !== "true") list.push(n); }); } catch (e) { /* ignore */ }
    });
    list = list.filter(function (c) { return !list.some(function (o) { return o !== c && c.contains(o); }); });
    return list.map(function (n) { return { el: n, text: clean(n.textContent), value: n.getAttribute("data-value") || "" }; }).filter(function (o) { return o.text; });
  }
  async function fillCombobox(f, res) {
    var el = f.els[0];
    var input = el.tagName === "INPUT" ? el : (el.querySelector && el.querySelector("input:not([type=hidden])"));
    var ctrl = (el.closest && el.closest(".select__control,[class*='-control']")) || el;
    var seen = [], opts = [], pick = null;
    try { el.focus(); } catch (e) { /* ignore */ }
    mouse(ctrl, ["pointerdown", "mousedown", "pointerup", "mouseup", ctrl === el && el.tagName !== "INPUT" ? "click" : "mouseup"]);
    opts = (await waitFor(function () { var o = comboOptions(f); return o.length ? o : null; }, 400)) || [];
    if (!opts.length) { key(input || el, "ArrowDown"); opts = (await waitFor(function () { var o = comboOptions(f); return o.length ? o : null; }, 400)) || []; }
    seen = texts(opts);
    pick = pickOption(opts, res);
    if (!pick && input && !res.decline) {
      var queries = uniq(res.query ? [res.query] : res.alts.slice(0, 3));
      for (var i = 0; i < queries.length && !pick; i++) {
        typeInto(input, queries[i]);
        opts = (await waitFor(function () { var o = comboOptions(f); return o.length && pickOption(o, res) ? o : null; }, 1500)) || comboOptions(f);
        seen = uniq(seen.concat(texts(opts))).slice(0, 40);
        pick = pickOption(opts, res);
      }
    }
    if (pick) {
      realClick(pick.el);
      await sleep(120);
      return { ok: true, value: pick.text };
    }
    if (input) { typeInto(input, ""); key(input, "Escape"); blur(input); } else key(el, "Escape");
    return { ok: false, options: seen };
  }

  // ===================================================================== apply a resolved answer
  async function applyAnswer(f, res, run) {
    var el = f.els[0], value;
    switch (f.kind) {
      case "text": case "textarea": {
        value = res.text != null ? res.text : (res.decline ? null : res.alts[0]);
        if (!value) return { ok: false };
        setText(el, value);
        if (res.loc || /location/.test(f.hint + " " + f.q)) await pickAutocomplete(el);
        return { ok: true, value: value };
      }
      case "contenteditable":
        value = res.text != null ? res.text : res.alts[0];
        setEditable(el, value);
        return { ok: true, value: value };
      case "select": {
        var opts = selectOpts(el), pick = pickOption(opts, res);
        if (!pick) return { ok: false, options: texts(opts) };
        el.focus && el.focus();
        nativeSet(el, pick.value); pick.el.selected = true;
        fire(el, "input"); fire(el, "change"); blur(el);
        return { ok: true, value: pick.text };
      }
      case "radio": case "checkgroup": case "btngroup": {
        var go = groupOpts(f), p = pickOption(go, res);
        if (!p) return { ok: false, options: texts(go) };
        if (f.kind === "btngroup") realClick(p.el);
        else await checkInput(p.el, true);
        return { ok: true, value: p.text };
      }
      case "combobox": return await fillCombobox(f, res);
    }
    return { ok: false };
  }
  async function checkInput(el, want) {
    if (el.checked === want) return;
    try { el.click(); } catch (e) { /* ignore */ }
    if (el.checked !== want) {
      var lab = null;
      try { lab = (el.id && el.getRootNode().querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest("label"); } catch (e) { /* ignore */ }
      if (lab) realClick(lab);
    }
    if (el.checked !== want && el.type === "checkbox") { el.checked = want; fire(el, "input"); fire(el, "change"); }
    await sleep(30);
  }
  /** Location-style text inputs (Lever, Greenhouse legacy, Google Places) need a dropdown suggestion clicked. */
  async function pickAutocomplete(el) {
    var sel = ".dropdown-results li,.dropdown-results div,.pac-item,.ui-autocomplete li,[role='option']";
    var opt = await waitFor(function () {
      var l = getRoots().reduce(function (a, r) { try { return a.concat(Array.prototype.slice.call(r.querySelectorAll(sel))); } catch (e) { return a; } }, []);
      return l.filter(visible)[0] || null;
    }, 1200);
    if (opt) { realClick(opt); await sleep(100); }
  }

  // ===================================================================== per-field processing
  var MARKETING = /newsletter|marketing|promotion|subscribe|receive (job |email|e-mail|text|sms|updates|news|communications|alerts|information)|\bsms\b|text messag|stay (in touch|connected)|future (job|opportunit|role|position)|talent (community|network|pool)|keep (me|my)|notify me|opt.?in to (receive|hear)|contact me (about|regarding) (other|future)/i;
  var CONSENT = /privacy|terms|acknowledg|certify|i (agree|accept|confirm|consent|understand|have read|attest)|accurate|true (and|&) (complete|correct)|complete and (accurate|correct)|data (processing|protection)|consent|gdpr|candidate (privacy|notice)|e-?sign/i;
  var TYPE_MAP = { text: "text", textarea: "textarea", contenteditable: "textarea", select: "select", radio: "radio", btngroup: "radio", checkbox: "checkbox", checkgroup: "checkbox", combobox: "combobox", file: "file" };

  function fileKind(f) {
    var el = f.els[0], s = norm(f.label + " " + (el.name || "") + " " + (el.id || "") + " " + (el.getAttribute("data-field") || ""));
    return /cover/.test(s) ? "cover_letter" : /resume|\bcv\b|curriculum/.test(s) ? "resume" : "other";
  }
  function tag(el) {
    var id = el.getAttribute("data-dash-id");
    if (!id) { id = "f" + (++counter); el.setAttribute("data-dash-id", id); }
    return id;
  }
  function miss(f, id, rep, options) {
    var m = { dashId: id, label: f.label || "(unlabeled)", type: TYPE_MAP[f.kind], required: !!f.required };
    if (f.els[0] && f.els[0].maxLength > 0) m.maxLength = f.els[0].maxLength;
    if (options && options.length) m.options = options;
    rep.missing.push(m);
  }

  async function processField(f, run) {
    var rep = run.report, id = tag(f.els[0]);
    if (f.kind === "file") { rep.files.push({ dashId: id, kind: fileKind(f), label: f.label || "(file)", required: !!f.required }); return; }
    if (!f.label && !f.hint) return;                 // unidentifiable control; do not guess
    if (isFilled(f)) return;
    var q = f.q;
    if (f.kind === "checkbox") {
      if (MARKETING.test(q)) return;                 // never opt in to marketing
      var r = resolve(f, run);
      if (r && r.yn) { if (r.alts[0] === "Yes") { await checkInput(f.els[0], true); rep.filled.push({ label: f.label, value: "checked" }); } return; }
      if (CONSENT.test(q)) {
        if (run.input.leaveConsent) { miss(f, id, rep); return; }   // Autofill: agreements are the applicant's to accept
        await checkInput(f.els[0], true); rep.filled.push({ label: f.label, value: "checked" }); return;
      }
      if (f.required) miss(f, id, rep);
      return;
    }
    var res = resolve(f, run);
    if (!res) { miss(f, id, rep); return; }
    var out = await applyAnswer(f, res, run);
    if (out.ok) rep.filled.push({ label: f.label, value: out.value });
    else miss(f, id, rep, out.options);
  }

  // ===================================================================== submit / captcha / confirmation
  function findSubmit(run) {
    var cands = qAll("button,input[type=submit],input[type=button],[role=button],a[role=button]"), best = null, bestScore = 0;
    cands.forEach(function (b) {
      try {
        if (!visible(b)) return;
        var t = clean(b.textContent || b.value || b.getAttribute("aria-label")), sc = 0;
        if (b.id === "submit_app" || b.id === "btn-submit") sc = 100;
        else if (/btn-submit|submit-?app/i.test(b.getAttribute("data-qa") || "")) sc = 90;
        else if (/submit( your)? application|send application/i.test(t)) sc = 50;
        else if (/^submit$/i.test(t)) sc = 40;
        else if (/^apply$/i.test(t)) sc = 20;
        if (!sc) return;
        if (b.type === "submit") sc += 5;
        var form = b.closest("form");
        if (form && form.querySelector("input:not([type=hidden]),textarea,select")) sc += 5;
        if (b.disabled) sc -= 3;
        if (sc > bestScore) { best = b; bestScore = sc; }
      } catch (e) { /* ignore */ }
    });
    return best ? tag(best) : null;
  }
  function hasCaptcha() {
    try {
      var found = false;
      qAll("iframe").forEach(function (f) {
        var s = f.getAttribute("src") || "";
        if (!/recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|turnstile/i.test(s)) return;
        if (/size=invisible/i.test(s)) return;
        if (visible(f)) found = true;
      });
      qAll(".g-recaptcha,.h-captcha,.cf-turnstile,#px-captcha").forEach(function (c) {
        if (c.getAttribute("data-size") === "invisible") return;
        if (visible(c)) found = true;
      });
      return found;
    } catch (e) { return false; }
  }
  var CONFIRM = /thank you for (applying|your application)|application (has been )?(submitted|received)|we('|’)ve received your application|thanks for applying|your application was received/i;
  function hasConfirmation() {
    try { return CONFIRM.test((document.body && (document.body.innerText || document.body.textContent)) || ""); } catch (e) { return false; }
  }

  // ===================================================================== public API
  function setScope(ats) {
    scopeEl = null;
    if (ats === "linkedin") { try { scopeEl = document.querySelector(".jobs-easy-apply-modal,[role=dialog]"); } catch (e) { scopeEl = null; } }
  }

  window.__dashFill = async function (input) {
    var report = { ats: (input && input.ats) || "generic", filled: [], missing: [], files: [], submit: null, captcha: false, confirmation: false, passwords: 0 };
    try {
      input = input || {};
      var P = input.profile || {};
      P.address = P.address || {}; P.links = P.links || {}; P.education = P.education || {}; P.eeo = P.eeo || {};
      var answers = {};
      Object.keys(input.answers || {}).forEach(function (k) { answers[alnum(k)] = input.answers[k]; });
      var run = { input: input, P: P, answers: answers, report: report };
      setScope(report.ats);
      rootsCache = null;
      counter = 0;
      qAll("[data-dash-id]").forEach(function (e) { var n = parseInt((e.getAttribute("data-dash-id") || "").replace(/\D/g, ""), 10); if (n > counter) counter = n; });

      var done = new WeakSet();
      for (var pass = 0; pass < 3; pass++) {
        rootsCache = null;
        var fields = discover(done), n = 0;
        for (var i = 0; i < fields.length; i++) {
          var f = fields[i];
          f.els.forEach(function (e) { done.add(e); });
          n++;
          try { await processField(f, run); } catch (e) { /* keep going */ }
        }
        if (!n) break;
        await sleep(250);     // conditional questions may have appeared
      }
      rootsCache = null;
      report.submit = findSubmit(run);
      report.captcha = hasCaptcha();
      report.confirmation = hasConfirmation();
      report.passwords = qAll("input[type=password]").filter(function (e) { return visible(e) && !e.value; }).length;
    } catch (e) { /* never throw */ }
    return report;
  };

  window.__dashState = function () {
    var state = { captcha: false, confirmation: false, errors: [] };
    try {
      rootsCache = null;
      scopeEl = null;
      try { scopeEl = document.querySelector(".jobs-easy-apply-modal"); } catch (e) { scopeEl = null; }
      state.captcha = hasCaptcha();
      state.confirmation = hasConfirmation();
      var errs = [], sel = "[role='alert'],.error,[class*='error' i]";
      qAll(sel).forEach(function (e) {
        try {
          if (!visible(e) || e.querySelector(sel)) return;       // leaf-most only
          var t = clean(e.textContent);
          if (t && t.length <= 200) errs.push(t);
        } catch (x) { /* ignore */ }
      });
      qAll("[aria-invalid='true']").forEach(function (e) {
        try {
          if (!visible(e) && !ctrlVisible(e)) return;
          var t = stripLabel(ownLabel(e) || e.getAttribute("placeholder") || humanize(e.getAttribute("name") || e.id));
          if (t) errs.push(t);
        } catch (x) { /* ignore */ }
      });
      state.errors = uniq(errs).slice(0, 20);
    } catch (e) { /* never throw */ }
    return state;
  };
})();
