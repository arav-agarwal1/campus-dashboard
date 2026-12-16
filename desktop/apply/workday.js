/* Workday candidate-experience adapter. Injected via webContents.executeJavaScript(fileContents).
 * Defines (idempotently) window.__dashWorkday(input) -> Promise<WorkdayStep>   (see server/apply/types.ts)
 * One call = inspect the CURRENT page, do that page's work, report what to click next.
 * Never fills passwords, never clicks Submit, never touches captchas, never throws. */
(function () {
  "use strict";
  window.__dashWdN = window.__dashWdN || 0;

  // ---------- small DOM helpers ----------
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var txt = function (el) { return el ? String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim() : ""; };
  var esc = function (s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };
  function vis(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function qs(root, sel) { return (root || document).querySelector(sel); }
  function byAuto(id, root) {
    var l = qa('[data-automation-id="' + id + '"]', root);
    for (var i = 0; i < l.length; i++) if (vis(l[i])) return l[i];
    return null;
  }
  function inp(el) { return !el ? null : (el.matches && el.matches("input,textarea") ? el : qs(el, "input,textarea")); }
  function tag(el) {
    if (!el) return null;
    var id = el.getAttribute("data-dash-id");
    if (!id) { id = "w" + (++window.__dashWdN); el.setAttribute("data-dash-id", id); }
    return id;
  }
  function click(el) {
    try { el.scrollIntoView({ block: "center" }); } catch (e) {}
    ["pointerdown", "mousedown", "pointerup", "mouseup"].forEach(function (t) {
      try { el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); } catch (e) {}
    });
    el.click();
  }
  function setText(el, val) {
    el.focus();
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    return el.value === val;
  }
  function key(el, k) {
    ["keydown", "keyup"].forEach(function (t) {
      el.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, bubbles: true, cancelable: true }));
    });
  }
  // When Workday overlays a click_filter div on a button, THAT is what must be clicked.
  function clickTarget(btn) {
    if (!btn) return null;
    var p = btn.parentElement;
    for (var i = 0; i < 3 && p; i++, p = p.parentElement) {
      var b = btn.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      var f = qa('[data-automation-id="click_filter"]', p).filter(function (el) {
        if (!vis(el)) return false;
        var r = el.getBoundingClientRect(); // only an overlay that actually covers this button
        return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
      })[0];
      if (f) return tag(f);
    }
    return tag(btn);
  }

  // ---------- labels / required ----------
  function cleanLabel(s) { return String(s || "").replace(/\*/g, " ").replace(/\brequired\b/ig, " ").replace(/\s+/g, " ").trim(); }
  function labelOf(c) {
    var l = qs(c, "label, legend, [data-automation-id='fieldLabel']");
    var t = l ? txt(l) : "";
    if (!t) { var a = qs(c, "[aria-label]"); t = a ? a.getAttribute("aria-label") : ""; }
    if (!t) t = txt(c).slice(0, 120);
    return t;
  }
  function isRequired(c, rawLabel) {
    return /\*/.test(rawLabel || "") || !!qs(c, '[aria-required="true"],[required]');
  }
  function labelFor(el) {
    var t = "";
    if (el.labels && el.labels[0]) t = txt(el.labels[0]);
    if (!t && el.id) { var l = qs(document, 'label[for="' + el.id.replace(/"/g, '\\"') + '"]'); t = txt(l); }
    if (!t) t = el.getAttribute("aria-label") || "";
    if (!t) t = txt(el.closest("label") || el.parentElement);
    return cleanLabel(t);
  }

  // ---------- option matching ----------
  var DECLINE = /decline|not wish|prefer not|do not want|don'?t want|choose not|not to (answer|disclose|self)/i;
  var YES = /^\s*yes\b/i, NO = /^\s*no\b/i;
  function score(opt, want) {
    var o = String(opt).toLowerCase().trim();
    if (!o) return 0;
    if (want instanceof RegExp) return want.test(opt) ? 500 - Math.min(o.length, 400) : 0;
    var w = String(want).toLowerCase().trim();
    if (!w) return 0;
    if (o === w) return 1000;
    if (new RegExp("^" + esc(w) + "\\b").test(o)) return 600 - Math.min(o.length, 300);
    if (o.indexOf(w) >= 0) return 300 - Math.min(o.length, 250);
    return 0;
  }
  function best(opts, wants) {
    wants = [].concat(wants);
    for (var i = 0; i < wants.length; i++) {
      var top = null, ts = 0;
      for (var j = 0; j < opts.length; j++) {
        var s = score(opts[j].t, wants[i]);
        if (s > ts) { ts = s; top = opts[j]; }
      }
      if (top) return top;
    }
    return null;
  }
  function getOptions() {
    var seen = [], out = [];
    qa('[data-automation-id="promptOption"], ul[role="listbox"] li[role="option"], [role="option"]').forEach(function (e) {
      if (!vis(e) || seen.indexOf(e) >= 0) return;
      seen.push(e);
      out.push({ el: e, t: (e.getAttribute("aria-label") || txt(e)).trim() });
    });
    return out;
  }
  async function waitOptions(ms) {
    var end = Date.now() + ms;
    while (Date.now() < end) {
      var o = getOptions();
      if (o.length) { await sleep(120); return getOptions(); }
      await sleep(100);
    }
    return [];
  }
  function btnText(b) { return txt(b); }
  function isPlaceholder(t) { return !t || /^(select( one)?|choose|--+)\s*$/i.test(t.trim()); }
  function closePopup() { try { key(document.activeElement || document.body, "Escape"); } catch (e) {} }

  /** Open a Workday listbox button, click the best option, verify the button text changed. Returns chosen text or null. */
  async function selectWorkdayDropdown(btn, want) {
    var before = btnText(btn);
    click(btn);
    var opts = await waitOptions(2000);
    if (!opts.length) return null;
    var pick = best(opts, want);
    if (!pick) { closePopup(); if (getOptions().length) click(btn); return null; }
    click(pick.el);
    await sleep(300);
    var after = btnText(btn);
    return (after !== before && !isPlaceholder(after)) || (!isPlaceholder(after) && score(after, want) > 0) ? (after || pick.t) : null;
  }

  /** Multiselect prompt widget ("How did you hear", field of study): click, optionally type, pick, descend menus. */
  async function promptSelect(c, wants, typeText) {
    var selected = function () { return qa('[data-automation-id="selectedItem"]', c).length > 0; };
    var trigger = qs(c, '[data-automation-id="multiselectInputContainer"]') || qs(c, '[data-automation-id="multiSelectContainer"] input') || qs(c, "input") || c;
    click(trigger);
    if (typeText) {
      var i = qs(c, 'input:not([type="hidden"])');
      if (i) { setText(i, typeText); key(i, "Enter"); }
    }
    for (var round = 0; round < 4; round++) {
      var opts = await waitOptions(1800);
      if (!opts.length) break;
      var pick = best(opts, wants) || (round > 0 ? opts[0] : null);
      if (!pick) break;
      click(pick.el);
      await sleep(400);
      if (selected()) return txt(qs(c, '[data-automation-id="selectedItem"]')) || pick.t;
    }
    closePopup();
    return null;
  }

  // ---------- captcha / errors ----------
  function hasCaptcha() {
    return qa('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],iframe[src*="challenges.cloudflare"],.g-recaptcha,.h-captcha,.cf-turnstile,[data-automation-id*="captcha" i]')
      .some(function (e) { return vis(e) && e.getBoundingClientRect().width > 60 && e.getBoundingClientRect().height > 40; });
  }

  // ---------- profile → answers ----------
  var STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming" };
  function stateWants(s) {
    s = String(s || "").trim();
    var up = s.toUpperCase(), name = STATES[up] || s;
    var abbr = Object.keys(STATES).filter(function (k) { return STATES[k].toLowerCase() === name.toLowerCase(); })[0] || up;
    return [new RegExp("^\\s*(" + esc(name) + "|" + esc(abbr) + ")\\s*$", "i"), name];
  }
  function degreeWant(d) {
    d = String(d || "");
    if (/bachelor/i.test(d)) return /bachelor/i;
    if (/master/i.test(d)) return /master/i;
    if (/doctor|ph\.?d/i.test(d)) return /doctor|ph\.?d/i;
    return d;
  }
  function eeoWant(v) { return !v || /decline/i.test(v) ? DECLINE : String(v); }
  function yn(b) { return typeof b === "boolean" ? (b ? YES : NO) : null; }

  /** label → desired answer (string for text/option text, RegExp for yes/no/decline) or null. */
  function answerFor(label, ctx) {
    var p = ctx.p, e = p.education || {}, a = p.address || {}, l = p.links || {}, ee = p.eeo || {};
    var rules = [
      [/previous(ly)? (worker|employee|employed|worked)|former (employee|worker)|worked (for|at) .* (before|previously)|have you (ever )?(been employed|worked)/i, function () { return NO; }],
      [/sponsor/i, function () { return yn(p.needsSponsorship); }],
      [/(authori[sz]ed|eligible|legally|legal right).*(work|employ)|work authori[sz]ation|(work|employ).*authori[sz]/i, function () { return yn(p.workAuthorizedUS); }],
      [/(at least|over|older than|minimum age).{0,20}(18|eighteen)|18 years|18 or older|are you 18|legal age/i, function () { return yn(p.over18); }],
      [/relocat/i, function () { return yn(p.willingToRelocate); }],
      [/hear about|how did you (find|hear)|referral source/i, function () { return p.howDidYouHear; }],
      [/linkedin/i, function () { return l.linkedin; }],
      [/github/i, function () { return l.github; }],
      [/website|portfolio|personal (site|url)/i, function () { return l.website || l.linkedin; }],
      [/current (employer|company)/i, function () { return p.currentEmployer; }],
      [/current (job )?title/i, function () { return p.currentTitle; }],
      [/school|university|institution/i, function () { return e.school; }],
      [/^degree|degree (type|level)/i, function () { return degreeWant(e.degree); }],
      [/field of study|major|discipline/i, function () { return e.major; }],
      [/gpa|grade point|overall result/i, function () { return e.gpa; }],
      [/hispanic|latino/i, function () { return eeoWant(ee.hispanic); }],
      [/race|ethnic/i, function () { return eeoWant(ee.race); }],
      [/gender|\bsex\b/i, function () { return eeoWant(ee.gender); }],
      [/veteran/i, function () { return eeoWant(ee.veteran); }],
      [/disab/i, function () { return eeoWant(ee.disability); }],
      [/^name$|full name|your name|signature/i, function () { return ctx.page === "self_identify" ? p.firstName + " " + p.lastName : null; }]
    ];
    for (var i = 0; i < rules.length; i++) if (rules[i][0].test(label)) { var v = rules[i][1](); if (v) return v; }
    var n = function (s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ""); }, nl = n(label);
    var keys = Object.keys(ctx.answers || {});
    for (var k = 0; k < keys.length; k++) {
      var nk = n(keys[k]);
      if (nk && nk === nl && ctx.answers[keys[k]]) return String(ctx.answers[keys[k]]);
    }
    return null;
  }

  // ---------- generic container filler (questions, disclosures, education, leftovers) ----------
  var TEXTSEL = 'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="password"]):not([type="button"]), textarea';
  var CONSENT = /terms|consent|acknowledg|agree|certify|conditions|privacy|attest/i;

  function addMissing(ctx, c, el, label, type, required, options) {
    ctx.step.missing.push({ dashId: tag(el || c), label: label, type: type, required: required, options: options, maxLength: el && el.maxLength > 0 ? el.maxLength : undefined });
  }
  async function fillContainer(c, ctx) {
    if (!vis(c) || qs(c, 'input[type="password"]') || qs(c, 'input[type="file"]')) return;
    var raw = labelOf(c), label = cleanLabel(raw), req = isRequired(c, raw);
    if (!label) return;
    var btn = qs(c, 'button[aria-haspopup="listbox"]');
    var prompt = qs(c, '[data-automation-id="multiSelectContainer"],[data-automation-id="multiselectInputContainer"]');
    var radios = qa('input[type="radio"]', c);
    var dateIn = qa('input[data-automation-id^="dateSection"]', c);
    var text = qs(c, TEXTSEL);
    var ans = answerFor(label, ctx), did = ctx.step.did;
    try {
      if (btn) {
        if (!isPlaceholder(btnText(btn))) return;
        if (!ans) { if (req) addMissing(ctx, c, btn, label, "select", true); return; }
        var ch = await selectWorkdayDropdown(btn, ans);
        if (ch) did.push("select " + label + " = " + ch); else if (req) addMissing(ctx, c, btn, label, "select", true);
      } else if (prompt) {
        if (qs(c, '[data-automation-id="selectedItem"]')) return;
        if (!ans) { if (req) addMissing(ctx, c, prompt, label, "combobox", true); return; }
        var wants = ans instanceof RegExp ? [ans] : [ans];
        var pc = await promptSelect(c, wants, /field of study|major/i.test(label) ? String(ans) : "");
        if (pc) did.push("prompt " + label + " = " + pc); else if (req) addMissing(ctx, c, prompt, label, "combobox", true);
      } else if (radios.length) {
        if (radios.some(function (r) { return r.checked; })) return;
        var opts = radios.map(function (r) { return { el: r, t: labelFor(r) }; });
        var pick = ans ? best(opts, ans) : null;
        if (pick) { click(pick.el); did.push("radio " + label + " = " + pick.t); }
        else if (req) addMissing(ctx, c, radios[0], label, "radio", true, opts.map(function (o) { return o.t; }));
      } else if (dateIn.length) {
        if (dateIn.some(function (i) { return i.value; })) return;
        if (ctx.page === "self_identify") {
          var d = new Date(), by = function (s) { return dateIn.filter(function (i) { return i.getAttribute("data-automation-id").indexOf(s) >= 0; })[0]; };
          var m = by("Month"), dd = by("Day"), y = by("Year");
          if (m && dd && y) {
            setText(m, String(d.getMonth() + 1).padStart(2, "0")); setText(dd, String(d.getDate()).padStart(2, "0")); setText(y, String(d.getFullYear()));
            did.push("date " + label + " = today");
          }
        } else if (req) addMissing(ctx, c, dateIn[0], label, "text", true);
      } else if (text) {
        if (text.value) return;
        var val = typeof ans === "string" ? ans : null;
        if (val && setText(text, val)) did.push("text " + label);
        else if (req || ctx.page === "questions" || text.tagName === "TEXTAREA") {
          addMissing(ctx, c, text, label, text.tagName === "TEXTAREA" ? "textarea" : "text", req);
        }
      }
    } catch (e) { did.push("error on " + label + ": " + (e && e.message)); if (req) addMissing(ctx, c, c, label, "text", true); }
  }
  async function fillGeneric(root, ctx, skip) {
    var cs = qa('[data-automation-id^="formField"]', root).filter(function (c) {
      return !(skip && skip(c)) && !qs(c, '[data-automation-id^="formField"]');
    });
    for (var i = 0; i < cs.length; i++) await fillContainer(cs[i], ctx);
    // standalone checkboxes: consent/terms, and the "I do not want to answer" disability choice
    qa('input[type="checkbox"]', root).forEach(function (cb) {
      try {
        if (!vis(cb) && !vis(cb.parentElement) || cb.checked || cb.closest('[data-automation-id="createAccountCheckbox"]')) return;
        var l = labelFor(cb);
        var want = CONSENT.test(l) || cb.getAttribute("data-automation-id") === "agreementCheckbox" ||
          (ctx.page === "self_identify" && /decline/i.test(ctx.p.eeo.disability || "decline") && DECLINE.test(l));
        if (want && ctx.leaveConsent && !(ctx.page === "self_identify" && DECLINE.test(l))) { ctx.step.left.push((l || "Agreement checkbox").slice(0, 80)); return; }
        if (want) { click(cb); ctx.step.did.push("checked " + (l || "checkbox").slice(0, 60)); }
      } catch (e) { ctx.step.did.push("checkbox error: " + (e && e.message)); }
    });
  }
  function setIf(ctx, id, val, root) {
    try {
      var el = inp(byAuto(id, root));
      if (!el || val == null || val === "" || el.value) return;
      if (setText(el, String(val))) ctx.step.did.push("set " + id);
    } catch (e) { ctx.step.did.push("error " + id + ": " + (e && e.message)); }
  }
  function collectFiles(ctx, root) {
    qa('input[type="file"]', root).forEach(function (f) {
      var c = f.closest('[data-automation-id^="formField"],[data-automation-id*="resume" i],section,div[role="group"]') || f.parentElement;
      if (qs(c, '[data-automation-id="file-upload-successful"]')) return;
      var l = cleanLabel(labelOf(c)) || "Resume";
      var kind = /cover/i.test(l) ? "cover_letter" : /resume|cv|upload|select files/i.test(l) || ctx.step.files.length === 0 ? "resume" : "other";
      ctx.step.files.push({ dashId: tag(f), kind: kind, label: l, required: isRequired(c, labelOf(c)) || kind === "resume" });
    });
    if (ctx.step.files.length) ctx.step.did.push("tagged " + ctx.step.files.length + " file input(s)");
  }

  // ---------- page detection ----------
  function nextBtn() {
    return byAuto("bottom-navigation-next-button") || byAuto("pageFooterNextButton");
  }
  function applyBtn() {
    var a = byAuto("adventureButton");
    if (a) return a;
    return qa("a,button").filter(function (b) { return vis(b) && /^apply( now)?$/i.test(txt(b)); })[0] || null;
  }
  function headText() {
    var parts = [txt(byAuto("progressBarActiveStep"))];
    qa("h1,h2,h3").forEach(function (h) { if (vis(h)) parts.push(txt(h)); });
    return parts.join(" | ").toLowerCase();
  }
  function detect() {
    var body = txt(document.body).toLowerCase(), has = byAuto, head = headText(), nb = nextBtn();
    if (/application (has been )?submitted|thank you for applying|your application has been (submitted|received)|successfully submitted/.test(body) && !(nb && /submit/i.test(txt(nb)))) return "submitted";
    if (/verification (e-?mail|link)|verify your (e-?mail|account)|check your e-?mail/.test(body) && !has("legalNameSection_firstName")) return "verify_email";
    if (has("verifyPassword") || has("createAccountSubmitButton")) return "create_account";
    if (has("signInSubmitButton") || (has("password") && has("email"))) return "signin";
    if (has("applyManually") || /start your application/.test(body) && has("autofillWithResume")) return "start";
    if (nb && /submit/i.test(txt(nb))) return "review";
    if (/review/.test(head) && /my information|my experience/.test(head) === false && nb) return "review";
    if (has("legalNameSection_firstName") || /my information/.test(head)) return "my_information";
    if (/my experience/.test(head) || has("file-upload-input-ref")) return "my_experience";
    if (/voluntary disclosures/.test(head)) return "voluntary_disclosures";
    if (/self.?identif/.test(head)) return "self_identify";
    if (/application questions|additional questions|questions/.test(head)) return "questions";
    if (/start your application/.test(body)) return "start";
    if (applyBtn()) return "job";
    return "unknown";
  }

  // ---------- per-page handlers ----------
  async function handleMyInformation(ctx) {
    var p = ctx.p, a = p.address || {}, root = qs(document, '[data-automation-id="applyFlowPage"]') || document;
    var hear = qa('[data-automation-id="formField-source"],[data-automation-id^="formField"]', root).filter(function (c) { return /hear about/i.test(labelOf(c)) && !qs(c, '[data-automation-id="selectedItem"]'); })[0];
    if (hear) {
      var h = await promptSelect(hear, [p.howDidYouHear, /linkedin/i, /job board/i, /company (web)?site|careers? (web)?site/i, /web ?site/i, /other/i]);
      if (h) ctx.step.did.push("how did you hear = " + h); else addMissing(ctx, hear, hear, "How did you hear about us?", "combobox", true);
    }
    var prev = qa('[data-automation-id^="formField"]', root).filter(function (c) { return /previous(ly)? (worker|employee|employed)/i.test(labelOf(c)) && qs(c, 'input[type="radio"]'); })[0];
    if (prev) await fillContainer(prev, ctx);
    var cb = byAuto("countryDropdown", root);
    if (cb && !/united states/i.test(btnText(cb))) {
      var cc = await selectWorkdayDropdown(cb, /united states of america|^united states$/i);
      ctx.step.did.push(cc ? "country = " + cc : "country not set");
    }
    setIf(ctx, "legalNameSection_firstName", p.firstName, root);
    setIf(ctx, "legalNameSection_lastName", p.lastName, root);
    setIf(ctx, "addressSection_addressLine1", a.line1, root);
    setIf(ctx, "addressSection_city", a.city, root);
    setIf(ctx, "addressSection_postalCode", a.zip, root);
    var sb = byAuto("addressSection_countryRegion", root);
    if (sb && a.state) {
      sb = sb.matches("button") ? sb : qs(sb, "button") || sb;
      if (isPlaceholder(btnText(sb))) {
        var s = await selectWorkdayDropdown(sb, stateWants(a.state));
        ctx.step.did.push(s ? "state = " + s : "state not set");
      }
    }
    var pt = byAuto("phone-device-type", root);
    if (pt) {
      pt = pt.matches("button") ? pt : qs(pt, "button") || pt;
      if (isPlaceholder(btnText(pt))) {
        var pd = await selectWorkdayDropdown(pt, /mobile|cell/i);
        ctx.step.did.push(pd ? "phone type = " + pd : "phone type not set");
      }
    }
    var digits = String(p.phone || "").replace(/\D/g, "");
    if (digits.length === 11 && digits[0] === "1") digits = digits.slice(1);
    setIf(ctx, "phone-number", digits, root);
    setIf(ctx, "email", p.email, root);
    await fillGeneric(root, ctx);
  }
  async function handleMyExperience(ctx) {
    var root = qs(document, '[data-automation-id="applyFlowPage"]') || document;
    collectFiles(ctx, root);
    await fillGeneric(root, ctx, function (c) { return !!c.closest('[data-automation-id^="workExperience"],[data-automation-id^="websiteSection"],[data-automation-id^="languageSection"],[data-automation-id^="certification"]'); });
    // (work experience is left to what Workday parsed; no entries added)
  }

  async function run(input) {
    var step = { page: "unknown", did: [], left: [], passwordFields: [], files: [], missing: [], next: null, nextIsSubmit: false, captcha: false, needsEmailVerification: false };
    try {
      var p = input.profile, mode = input.mode || "create";
      p.eeo = p.eeo || {};
      // leaveConsent (the Autofill button): terms and attestation boxes are left for the applicant to tick.
      var ctx = { p: p, answers: input.answers || {}, step: step, page: "unknown", leaveConsent: !!input.leaveConsent };
      var page = "unknown";
      for (var i = 0; i < 6; i++) { page = detect(); if (page !== "unknown") break; await sleep(500); }
      step.page = ctx.page = page;
      step.captcha = hasCaptcha();
      var nb = nextBtn();

      if (page === "job") {
        step.next = clickTarget(applyBtn()); step.did.push("job page: Apply");
      } else if (page === "start") {
        var am = byAuto("applyManually") || qa("a,button,div[role='button']").filter(function (b) { return vis(b) && /apply manually/i.test(txt(b)); })[0] || byAuto("useMyLastApplication") || byAuto("autofillWithResume");
        step.next = clickTarget(am); step.did.push("start modal: " + (am ? txt(am).slice(0, 30) : "no option found"));
      } else if (page === "signin") {
        var link = byAuto("createAccountLink");
        if (mode === "create" && link) { step.next = clickTarget(link); step.did.push("sign-in page: going to Create Account"); }
        else {
          setIf(ctx, "email", p.email);
          var pw = inp(byAuto("password")); if (pw) step.passwordFields.push(tag(pw));
          step.next = clickTarget(byAuto("signInSubmitButton"));
          step.did.push("sign-in page: email filled, password pending");
        }
      } else if (page === "create_account") {
        setIf(ctx, "email", p.email);
        ["password", "verifyPassword"].forEach(function (id) { var e = inp(byAuto(id)); if (e) step.passwordFields.push(tag(e)); });
        var cbx = byAuto("createAccountCheckbox"); cbx = cbx && (cbx.matches('input[type="checkbox"]') ? cbx : qs(cbx, 'input[type="checkbox"]') || cbx);
        if (cbx && !cbx.checked && ctx.leaveConsent) step.left.push("Create-account terms checkbox");
        else if (cbx && !cbx.checked) { click(cbx); step.did.push("checked create-account terms"); }
        step.next = clickTarget(byAuto("createAccountSubmitButton"));
        step.did.push("create account page: email filled, passwords pending");
      } else if (page === "verify_email") {
        step.needsEmailVerification = true; step.did.push("verification email sent; waiting for link");
      } else if (page === "my_information") { await handleMyInformation(ctx); }
      else if (page === "my_experience") { await handleMyExperience(ctx); }
      else if (page === "questions" || page === "voluntary_disclosures" || page === "self_identify") {
        await fillGeneric(qs(document, '[data-automation-id="applyFlowPage"]') || document, ctx);
      } else if (page === "review") {
        step.nextIsSubmit = !!(nb && /submit/i.test(txt(nb)));
        step.did.push("review page; not submitting");
      } else if (page === "submitted") {
        step.did.push("application submitted");
      } else { step.did.push("unrecognized page: " + headText().slice(0, 80)); }

      if (["my_information", "my_experience", "questions", "voluntary_disclosures", "self_identify", "review", "unknown"].indexOf(page) >= 0 && nb) step.next = clickTarget(nb);
      var eb = qa('[data-automation-id="errorBanner"],[data-automation-id="errorMessage"]').filter(vis)[0];
      if (eb) step.error = txt(eb).slice(0, 300);
      step.captcha = step.captcha || hasCaptcha();
    } catch (e) { step.error = String(e && e.message || e); }
    return step;
  }

  window.__dashWorkday = function (input) {
    return run(input).catch(function (e) {
      return { page: "unknown", did: [], passwordFields: [], files: [], missing: [], next: null, nextIsSubmit: false, captcha: false, needsEmailVerification: false, error: String(e && e.message || e) };
    });
  };
  window.__dashWorkday.selectDropdown = selectWorkdayDropdown;
})();
