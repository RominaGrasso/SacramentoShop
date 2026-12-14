(function (global) {
  function adminEntryUrl(locationLike) {
    const loc = locationLike || global.location || {};
    const host = String(loc.hostname || "");
    const origin = String(loc.origin || "").replace(/\/+$/, "");
    if (host === "localhost" || host === "127.0.0.1") {
      if (origin) return `${origin}/Home/admin.html`;
      return "/Home/admin.html";
    }
    if (origin && /^https?:$/i.test(String(loc.protocol || "https:"))) {
      return `${origin}/Home/admin.html`;
    }
    return "https://sacraadventures.com/Home/admin.html";
  }

  function activationCopy(role) {
    if (role === "guide") {
      return {
        title: "¡Tu cuenta está lista!",
        body: "Ya podés acceder al Portal de Guías de Sacramento Adventures y consultar tus próximas actividades.",
        button: "Ingresar al Portal de Guías"
      };
    }
    return {
      title: "¡Tu cuenta está lista!",
      body: "Ya podés acceder al panel de operaciones de Sacramento Adventures.",
      button: "Ingresar al Admin"
    };
  }

  global.SacramentoOpsSetPassword = { adminEntryUrl, activationCopy };
})(typeof window !== "undefined" ? window : globalThis);
