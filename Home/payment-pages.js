(function () {
  "use strict";

  const POLL_INTERVAL_MS = 1500;
  const POLL_MAX_MS = 45000;
  const WATCHDOG_MS = 45000;
  const FETCH_TIMEOUT_MS = 15000;

  function sacramentoI18nTable() {
    if (typeof translations !== "undefined" && translations) return translations;
    if (typeof window !== "undefined" && window.__SACRAMENTO_TRANSLATIONS) return window.__SACRAMENTO_TRANSLATIONS;
    return {};
  }

  function sacramentoLanguage() {
    const lang = String(
      typeof window.getInitialLanguage === "function"
        ? window.getInitialLanguage()
        : localStorage.getItem("selectedLanguage") || "en"
    ).toLowerCase();
    const table = sacramentoI18nTable();
    return table[lang] ? lang : "en";
  }

  function getI18nText(key, fallback) {
    const lang = sacramentoLanguage();
    const tr = sacramentoI18nTable();
    if (tr?.[lang]?.[key]) return tr[lang][key];
    if (tr?.en?.[key]) return tr.en[key];
    return fallback;
  }

  function paymentsApiBase() {
    if (typeof window !== "undefined" && window.SacramentoPaymentsApi?.resolvePaymentsApiBase) {
      return window.SacramentoPaymentsApi.resolvePaymentsApiBase();
    }
    if (typeof window === "undefined") return "";
    if (window.SACRAMENTO_PAYMENTS_API_BASE) {
      return String(window.SACRAMENTO_PAYMENTS_API_BASE).replace(/\/+$/, "");
    }
    const host = window.location?.hostname || "";
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:8787";
    }
    return "https://sacramento-payments-test.onrender.com";
  }

  function resultApiCandidates(ref) {
    const path = `/api/payments/result?ref=${encodeURIComponent(ref)}`;
    const base = paymentsApiBase();
    const host = window.location?.hostname || "";
    const list = [`${base}${path}`];
    if ((host === "localhost" || host === "127.0.0.1") && window.location?.protocol !== "file:") {
      list.unshift(path);
    }
    return [...new Set(list)];
  }

  function readLocationParams() {
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash.replace(/^\?/, "").replace(/^#/, "");
    if (hash) {
      new URLSearchParams(hash).forEach((v, k) => {
        if (!params.has(k)) params.set(k, v);
      });
    }
    return params;
  }

  function readRefFromLocation() {
    const params = readLocationParams();
    return String(
      params.get("ref") || params.get("ClientReferenceId") || params.get("clientReferenceId") || ""
    ).trim();
  }

  function hasExplicitCancelOrError() {
    const params = readLocationParams();
    const truthy = (v) => {
      const s = String(v || "")
        .trim()
        .toLowerCase();
      return s && s !== "0" && s !== "false" && s !== "no";
    };
    for (const key of ["cancel", "cancelled", "canceled", "aborted", "abort"]) {
      if (truthy(params.get(key))) return true;
    }
    if (truthy(params.get("error")) || truthy(params.get("ErrorMessage")) || truthy(params.get("errorMessage"))) {
      return true;
    }
    const resultCode = Number(params.get("ResultCode") ?? params.get("resultCode"));
    if (Number.isFinite(resultCode) && resultCode === 2) return true;
    const status = String(params.get("status") || params.get("payment_status") || "")
      .trim()
      .toLowerCase();
    if (["cancelled", "canceled", "failed", "error", "rejected", "declined"].includes(status)) return true;
    return false;
  }

  function deriveOutcomeFromPaymentStatus(paymentStatus) {
    const s = String(paymentStatus || "").toLowerCase();
    if (s === "approved") return "success";
    if (s === "failed") return "failed";
    if (s === "pending" || s === "awaiting_payment") return "pending";
    return "processing";
  }

  function resolveOutcome(data) {
    if (data?.outcome != null && String(data.outcome).trim() !== "") {
      return String(data.outcome);
    }
    if (data?.paymentStatus != null) {
      return deriveOutcomeFromPaymentStatus(data.paymentStatus);
    }
    return "processing";
  }

  async function fetchPaymentResult(ref) {
    const candidates = resultApiCandidates(ref);
    let lastError = null;
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });
        if (!res.ok) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        return await res.json();
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("result_fetch_failed");
  }

  function pageForOutcome(outcome, ref) {
    if (outcome === "success") return "payment-success.html";
    const refParam = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    if (outcome === "pending") return `payment-pending.html${refParam}`;
    return `payment-failed.html${refParam}`;
  }

  function applyWhatsAppLink() {
    const waBtn = document.getElementById("paymentWaBtn");
    if (!waBtn) return;
    const text = getI18nText(
      "payment_wa_prefill",
      "Hello! I have a question about my Sacramento Adventures payment."
    );
    waBtn.href =
      typeof window.sacramentoBuildWhatsAppUrl === "function"
        ? window.sacramentoBuildWhatsAppUrl("59898945542", text)
        : "https://wa.me/59898945542?text=" + encodeURIComponent(text);
    if (waBtn.getAttribute("target") === "_blank") waBtn.removeAttribute("target");
  }

  async function pollPaymentResult(ref) {
    const started = Date.now();
    while (Date.now() - started < POLL_MAX_MS) {
      const data = await fetchPaymentResult(ref);
      const outcome = resolveOutcome(data);
      if (outcome !== "processing") {
        window.location.replace(pageForOutcome(outcome, ref));
        return;
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }
    window.location.replace(`payment-pending.html${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`);
  }

  async function runReturnRouter() {
    if (hasExplicitCancelOrError()) {
      window.location.replace(pageForOutcome("failed", readRefFromLocation()));
      return;
    }

    const ref = readRefFromLocation();
    if (!ref) {
      window.location.replace("payment-failed.html");
      return;
    }

    const watchdog = window.setTimeout(() => {
      if (document.body?.classList.contains("page-payment-return")) {
        const pendingRef = readRefFromLocation();
        window.location.replace(
          `payment-pending.html${pendingRef ? `?ref=${encodeURIComponent(pendingRef)}` : ""}`
        );
      }
    }, WATCHDOG_MS);

    try {
      await pollPaymentResult(ref);
    } catch {
      window.location.replace(`payment-pending.html?ref=${encodeURIComponent(ref)}`);
    } finally {
      window.clearTimeout(watchdog);
    }
  }

  function resolveApiCandidates() {
    const path = "/api/payments/resolve";
    const base = paymentsApiBase();
    const host = window.location?.hostname || "";
    const list = [`${base}${path}`];
    if ((host === "localhost" || host === "127.0.0.1") && window.location?.protocol !== "file:") {
      list.unshift(path);
    }
    return [...new Set(list)];
  }

  function isAbortLikeError(err) {
    const name = err && err.name ? String(err.name) : "";
    return name === "TimeoutError" || name === "AbortError";
  }

  function parseRetryAfterSec(res) {
    const raw = Number(res.headers.get("Retry-After"));
    if (Number.isFinite(raw) && raw > 0) return Math.min(Math.ceil(raw), 120);
    return 8;
  }

  function isReachablePaymentsApiUrl(url) {
    const value = String(url || "");
    const base = paymentsApiBase();
    if (base && value.startsWith(base)) return true;
    return /localhost:8787|127\.0\.0\.1:8787|onrender\.com/i.test(value);
  }

  function showPaymentRetryNotice(text) {
    const notice = document.getElementById("paymentRetryNotice");
    if (!notice) return;
    notice.hidden = false;
    notice.textContent = String(text || "");
  }

  function hideRetryIncentive() {
    const retry = document.getElementById("paymentRetryBtn") || document.getElementById("paymentPendingRetryBtn");
    if (retry) {
      retry.hidden = true;
      retry.disabled = true;
    }
    const hint = document.getElementById("paymentPendingRetryHint");
    if (hint) hint.hidden = true;
  }

  async function requestNewPaymentCheckout(ref, options = {}) {
    const retryReason =
      String(options.retryReason || "user_retry").trim() === "user_retry_pending"
        ? "user_retry_pending"
        : "user_retry";
    const refValue = String(ref || "").trim();
    if (!/^[a-f0-9]{64}$/i.test(refValue)) {
      throw new Error("invalid_ref");
    }
    const body = {
      ref: refValue,
      forceNewAttempt: true,
      retryReason
    };
    const candidates = resolveApiCandidates();
    let lastError = null;
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          body: JSON.stringify(body)
        });
        let created = null;
        try {
          created = await res.json();
        } catch {
          created = null;
        }
        if (res.status === 429) {
          return { stay: true, kind: "rate_limited", retryAfterSec: parseRetryAfterSec(res) };
        }
        if (res.status === 504 || created?.code === "CHECKOUT_AMBIGUOUS") {
          return { stay: true, kind: "ambiguous" };
        }
        if (created?.alreadyApproved === true) {
          return { alreadyApproved: true };
        }
        if (!res.ok) {
          if (!isReachablePaymentsApiUrl(url) && (res.status === 404 || res.status === 405)) {
            lastError = new Error(`HTTP ${res.status}`);
            continue;
          }
          return {
            stay: true,
            kind: created?.code === "CHECKOUT_REJECTED" ? "confirmed_error" : "confirmed_error",
            code: created?.code || ""
          };
        }
        const paymentUrl = String(created?.paymentUrl || created?.url || "").trim();
        if (!paymentUrl) {
          lastError = new Error("missing_payment_url");
          continue;
        }
        return { paymentUrl };
      } catch (err) {
        if (isAbortLikeError(err)) {
          return { stay: true, kind: "ambiguous" };
        }
        lastError = err;
      }
    }
    return { stay: true, kind: "confirmed_error", cause: lastError };
  }

  function bindPaymentRetryButton(buttonId, retryReason) {
    const retry = document.getElementById(buttonId);
    if (!retry) return;
    retry.addEventListener("click", (e) => {
      e.preventDefault();
      const ref = readRefFromLocation();
      if (!ref) {
        showPaymentRetryNotice(
          getI18nText("payment_retry_error", "The payment request was not accepted. You can try again in a moment.")
        );
        return;
      }
      retry.disabled = true;
      requestNewPaymentCheckout(ref, { retryReason })
        .then((result) => {
          if (result?.alreadyApproved) {
            window.location.replace("payment-success.html");
            return;
          }
          if (result?.stay) {
            if (result.kind === "rate_limited") {
              const waitSec = result.retryAfterSec || 8;
              showPaymentRetryNotice(
                getI18nText("payment_retry_wait", "Please wait {n} seconds before trying again.").replace(
                  "{n}",
                  String(waitSec)
                )
              );
              window.setTimeout(() => {
                retry.disabled = false;
              }, waitSec * 1000);
              return;
            }
            if (result.kind === "ambiguous") {
              hideRetryIncentive();
              showPaymentRetryNotice(
                getI18nText(
                  "payment_retry_ambiguous",
                  "We could not confirm the result of that request. Please do not start another payment yet. If you need help, contact us on WhatsApp."
                )
              );
              applyWhatsAppLink();
              const waBtn = document.getElementById("paymentWaBtn");
              if (waBtn) waBtn.hidden = false;
              return;
            }
            showPaymentRetryNotice(
              getI18nText(
                "payment_retry_error",
                "The payment request was not accepted. You can try again in a moment."
              )
            );
            retry.disabled = false;
            return;
          }
          window.location.replace(result.paymentUrl);
        })
        .catch(() => {
          showPaymentRetryNotice(
            getI18nText(
              "payment_retry_error",
              "The payment request was not accepted. You can try again in a moment."
            )
          );
          retry.disabled = false;
        });
    });
  }

  function bindRetry() {
    bindPaymentRetryButton("paymentRetryBtn", "user_retry");
    bindPaymentRetryButton("paymentPendingRetryBtn", "user_retry_pending");
  }

  function boot() {
    applyWhatsAppLink();
    bindRetry();
    if (document.body.classList.contains("page-payment-return")) {
      runReturnRouter();
    }
  }

  window.SacramentoPaymentPages = { getI18nText, runReturnRouter, bindRetry, applyWhatsAppLink };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
