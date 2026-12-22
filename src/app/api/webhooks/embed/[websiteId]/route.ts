import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne } from '@/lib/db';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import { DEFAULT_PRODUCTION_APP_URL } from '@/lib/webhooks/security';

/**
 * GET /api/webhooks/embed/[websiteId]
 * Serves a lightweight, zero-secret JavaScript snippet that can be added to
 * Google Tag Manager or `<head>` on any of the 16 registered dental clinic websites.
 * Automatically captures patient enquiries across all appointment/contact form pages
 * without exposing any secret API key in the browser and without altering existing form submission behavior.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ websiteId: string }> }
) {
  const { websiteId } = await context.params;
  const cleanId = (websiteId || '')
    .replace(/\.js$/i, '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '');

  if (!cleanId) {
    return new NextResponse('// Invalid dental website ID', {
      status: 400,
      headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
    });
  }

  try {
    await ensureWebhookSystemSchema();
    const row = await queryOne<RowDataPacket>(
      `SELECT website_id, status, site_category
       FROM websites
       WHERE website_id = ?
       LIMIT 1`,
      [cleanId]
    );

    if (!row || row.site_category !== 'dental' || row.status !== 'active') {
      return new NextResponse('// Dental webhook integration inactive or unregistered', {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=60',
        },
      });
    }
  } catch {
    // Serve collector resiliently using the requested websiteId
  }

  const origin =
    request.nextUrl.origin &&
    !request.nextUrl.origin.includes('localhost') &&
    !request.nextUrl.origin.includes('127.0.0.1')
      ? request.nextUrl.origin.replace(/\/+$/, '')
      : DEFAULT_PRODUCTION_APP_URL;

  const captureUrl = `${origin}/api/webhooks/form-capture`;

  const js = `(function(){
  if (window.__ipopiDentalWebhookBound_${cleanId}) return;
  var host = String(window.location.hostname || "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    /^192\\.168\\.\\d+\\.\\d+$/.test(host) ||
    /^10\\.\\d+\\.\\d+\\.\\d+$/.test(host) ||
    host.endsWith(".local")
  ) {
    return;
  }
  window.__ipopiDentalWebhookBound_${cleanId} = true;
  var ENDPOINT = ${JSON.stringify(captureUrl)};
  var WEBSITE_ID = ${JSON.stringify(cleanId)};

  function pick(entries, patterns) {
    for (var p = 0; p < patterns.length; p++) {
      var re = patterns[p];
      for (var i = 0; i < entries.length; i++) {
        if (re.test(entries[i][0]) && entries[i][1]) return entries[i][1];
      }
    }
    return "";
  }

  document.addEventListener("submit", function(ev) {
    try {
      var form = ev.target;
      if (!form || form.tagName !== "FORM") return;
      function humanizeKey(rawKey) {
        return String(rawKey || "")
          .replace(/\\[\\]$/g, "")
          .replace(/[_\\-]+/g, " ")
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .replace(/\\s+/g, " ")
          .trim()
          .replace(/\\b\\w/g, function(c) { return c.toUpperCase(); });
      }

      function resolveFieldLabel(formEl, fieldKey) {
        try {
          var esc = window.CSS && CSS.escape ? CSS.escape(fieldKey) : fieldKey.replace(/"/g, "");
          var input = formEl.querySelector('[name="' + esc + '"]');
          if (input) {
            if (input.id) {
              var idEsc = window.CSS && CSS.escape ? CSS.escape(input.id) : input.id.replace(/"/g, "");
              var lbl = formEl.querySelector('label[for="' + idEsc + '"]') || document.querySelector('label[for="' + idEsc + '"]');
              if (lbl && lbl.textContent) {
                var txt = lbl.textContent.replace(/\\*/g, "").replace(/\\s+/g, " ").trim();
                if (txt && txt.length <= 60) return txt;
              }
            }
            var wrapLbl = input.closest ? input.closest("label") : null;
            if (wrapLbl && wrapLbl.textContent) {
              var wTxt = wrapLbl.textContent.replace(/\\*/g, "").replace(/\\s+/g, " ").trim();
              if (wTxt && wTxt.length <= 60) return wTxt;
            }
            var prev = input.previousElementSibling;
            if (prev && prev.tagName === "LABEL" && prev.textContent) {
              var pTxt = prev.textContent.replace(/\\*/g, "").replace(/\\s+/g, " ").trim();
              if (pTxt && pTxt.length <= 60) return pTxt;
            }
            var aria = input.getAttribute("aria-label");
            if (aria && aria.trim().length <= 60) return aria.trim();
            var ph = input.getAttribute("placeholder");
            if (ph && ph.trim().length <= 50 && !/^enter\\s/i.test(ph.trim())) {
              return ph.replace(/\\*/g, "").trim();
            }
          }
        } catch (err) {}
        return humanizeKey(fieldKey);
      }

      function detectFormName(formEl) {
        try {
          var aria = formEl.getAttribute("aria-label") || formEl.getAttribute("data-form-name") || formEl.getAttribute("title");
          if (aria && aria.trim()) return aria.trim().slice(0, 100);
          var container = formEl.parentElement;
          for (var depth = 0; depth < 3 && container; depth++) {
            var heading = container.querySelector("h1, h2, h3, h4, .modal-title");
            if (heading && heading.textContent) {
              var h = heading.textContent.replace(/\\s+/g, " ").trim();
              if (h && h.length >= 3 && h.length <= 90) return h;
            }
            container = container.parentElement;
          }
          if (formEl.id) return humanizeKey(formEl.id);
          var nameAttr = formEl.getAttribute("name");
          if (nameAttr) return humanizeKey(nameAttr);
        } catch (err) {}
        return "Website Enquiry Form";
      }

      var fd = new FormData(form);
      var entries = [];
      var formFields = [];
      var submittedFields = {};
      fd.forEach(function(val, key) {
        if (typeof val === "string") {
          var v = val.trim();
          var cleanKey = String(key || "").trim();
          if (
            v &&
            cleanKey &&
            !/password|card|cvv|token|csrf|captcha|_hp|honeypot|^_method$/i.test(cleanKey)
          ) {
            entries.push([cleanKey.toLowerCase(), v]);
            var label = resolveFieldLabel(form, cleanKey);
            formFields.push({
              label: label || humanizeKey(cleanKey),
              name: cleanKey,
              value: v.slice(0, 1000)
            });
            submittedFields[cleanKey] = v.slice(0, 1000);
          }
        }
      });

      var phone = pick(entries, [/phone|mobile|tel|contact|whatsapp|cell|number/i]);
      if (!phone) {
        var telInput = form.querySelector('input[type="tel"]');
        if (telInput && telInput.value) phone = telInput.value.trim();
      }
      var digits = (phone || "").replace(/\\D/g, "");
      if (digits.length < 7) return;

      var name = pick(entries, [/patient_name|full_name|fullname|your[-_ ]?name|^name$|fname|first[-_ ]?name/i]);
      var last = pick(entries, [/lname|last[-_ ]?name/i]);
      if (name && last && name.toLowerCase().indexOf(last.toLowerCase()) === -1) {
        name = name + " " + last;
      }
      if (!name) name = "Website Patient";

      var email = pick(entries, [/email|e-mail|mail/i]);
      if (!email) {
        var emailInput = form.querySelector('input[type="email"]');
        if (emailInput && emailInput.value) email = emailInput.value.trim();
      }

      var subject = pick(entries, [/^subject$|topic|reason|concern/i]);
      var service = pick(entries, [/treatment|service|procedure|model|department|specialty|dental_service/i]);
      var preferredDate = pick(entries, [/preferred[-_ ]?date|appointment[-_ ]?date|^date$|visit[-_ ]?date|schedule[-_ ]?date/i]);
      var preferredTime = pick(entries, [/preferred[-_ ]?time|appointment[-_ ]?time|^time$|slot/i]);
      var message = pick(entries, [/message|notes|comment|comments|enquiry|inquiry|details|description/i]);
      var location = pick(entries, [/location|branch|clinic|city|office/i]);
      var formType = pick(entries, [/^type$|form[-_ ]?type/i]);
      var formName = detectFormName(form);
      var formId = form.id || form.getAttribute("name") || null;
      var formAction = form.getAttribute("action") || null;

      function detectFormCategory(fId, fType, fAction, fName, pPath, hasSubject) {
        var idLow = String(fId || "").toLowerCase();
        var typeLow = String(fType || "").toLowerCase();
        var actLow = String(fAction || "").toLowerCase();
        var nameLow = String(fName || "").toLowerCase();
        var pathLow = String(pPath || "").toLowerCase();

        if (
          typeLow === "request_appointment" ||
          idLow.indexOf("appointment-page") !== -1 ||
          pathLow.indexOf("/appointment") === 0
        ) {
          return "request_appointment";
        }
        if (
          idLow.indexOf("banner") !== -1 ||
          actLow.indexOf("banner-appointment") !== -1 ||
          typeLow.indexOf("banner") !== -1
        ) {
          return "banner_appointment";
        }
        if (
          idLow.indexOf("contact") !== -1 ||
          actLow.indexOf("/contact") !== -1 ||
          pathLow.indexOf("/contact") === 0 ||
          hasSubject
        ) {
          return "contact";
        }
        if (
          idLow.indexOf("appointment") !== -1 ||
          actLow.indexOf("appointment") !== -1 ||
          nameLow.indexOf("appointment") !== -1
        ) {
          return "appointment";
        }
        return "appointment";
      }

      var formCategory = detectFormCategory(
        formId,
        formType,
        formAction,
        formName,
        window.location.pathname,
        Boolean(subject)
      );

      var urlParams = {};
      try {
        var sp = new URLSearchParams(window.location.search || "");
        ["gclid", "gbraid", "wbraid", "utm_source", "utm_medium", "utm_campaign", "utm_term"].forEach(function(k) {
          var pv = sp.get(k);
          if (pv) urlParams[k] = pv.slice(0, 200);
        });
      } catch (err) {}

      var treatmentSummary = service || subject || (message ? message.slice(0, 120) : "") || formName || document.title.slice(0, 120) || null;

      var payload = JSON.stringify({
        website_id: WEBSITE_ID,
        event: "new_lead",
        data: {
          name: name,
          phone: phone,
          raw_phone: phone,
          email: email || null,
          model: treatmentSummary,
          location: location || null,
          subject: subject || null,
          service: service || null,
          preferred_date: preferredDate || null,
          preferred_time: preferredTime || null,
          message: message || null,
          form_category: formCategory,
          form_name: formName,
          form_id: formId,
          form_type: formType || null,
          form_action: formAction,
          page_url: window.location.href,
          page_path: window.location.pathname,
          page_title: document.title ? document.title.slice(0, 180) : null,
          gclid: urlParams.gclid || null,
          utm_source: urlParams.utm_source || null,
          utm_medium: urlParams.utm_medium || null,
          utm_campaign: urlParams.utm_campaign || null,
          form_fields: formFields,
          submitted_fields: submittedFields,
          source: formName + " (" + window.location.pathname + ")"
        },
        created_at: new Date().toISOString()
      });

      if (window.fetch) {
        fetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body: payload,
          keepalive: true,
          mode: "cors",
          credentials: "omit"
        }).catch(function() {
          if (navigator.sendBeacon) {
            navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: "text/plain;charset=UTF-8" }));
          }
        });
        return;
      }
      if (navigator.sendBeacon) {
        navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: "text/plain;charset=UTF-8" }));
      }
    } catch (e) {}
  }, true);
})();`;

  return new NextResponse(js, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache, max-age=0, must-revalidate',
    },
  });
}
