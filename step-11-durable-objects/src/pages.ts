function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderShell(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Stockroom</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      max-width: 440px;
      margin: 48px auto;
      padding: 0 16px;
      line-height: 1.5;
    }
    .card {
      border: 1px solid rgba(128,128,128,0.3);
      border-radius: 12px;
      padding: 24px;
    }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p.sub { opacity: 0.8; font-size: 0.9rem; margin: 0 0 20px; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-top: 12px; }
    input {
      width: 100%;
      box-sizing: border-box;
      padding: 10px 12px;
      margin-top: 4px;
      border-radius: 8px;
      border: 1px solid rgba(128,128,128,0.4);
      font-size: 0.95rem;
    }
    button {
      width: 100%;
      padding: 10px 14px;
      margin-top: 16px;
      border-radius: 8px;
      border: 0;
      background: #2563eb;
      color: #fff;
      font-weight: 600;
      font-size: 0.95rem;
      cursor: pointer;
    }
    button.secondary {
      background: transparent;
      color: inherit;
      border: 1px solid rgba(128,128,128,0.4);
    }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tabs button { margin-top: 0; }
    .error { color: #dc2626; font-size: 0.88rem; margin-top: 12px; min-height: 1.2em; }
    .meta {
      background: rgba(128,128,128,0.1);
      border-radius: 8px;
      padding: 12px;
      font-size: 0.88rem;
      margin: 12px 0;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div class="card">${body}</div>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none';",
    },
  });
}

export function renderLoginPage(requestUrl: URL): Response {
  const queryString = requestUrl.search;
  const body = `
    <h1>Sign in to Stockroom</h1>
    <p class="sub">Sign in or create an account to connect Claude or ChatGPT to your company workspace.</p>
    <div class="tabs">
      <button type="button" id="tab-signin">Sign in</button>
      <button type="button" id="tab-signup" class="secondary">Create account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" class="hidden">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Bilal Ahmed" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <label for="password">Password (min 8 characters)</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" />
      <button type="submit" id="submit-btn">Sign in</button>
      <div class="error" id="err"></div>
    </form>
    <script>
      let mode = "signin";
      const tabSignin = document.getElementById("tab-signin");
      const tabSignup = document.getElementById("tab-signup");
      const nameWrap = document.getElementById("name-wrap");
      const submitBtn = document.getElementById("submit-btn");
      const errEl = document.getElementById("err");
      const form = document.getElementById("auth-form");
      const qs = ${JSON.stringify(queryString)};

      function setMode(next) {
        mode = next;
        errEl.textContent = "";
        if (mode === "signup") {
          nameWrap.classList.remove("hidden");
          tabSignup.classList.remove("secondary");
          tabSignin.classList.add("secondary");
          submitBtn.textContent = "Create account & continue";
        } else {
          nameWrap.classList.add("hidden");
          tabSignin.classList.remove("secondary");
          tabSignup.classList.add("secondary");
          submitBtn.textContent = "Sign in";
        }
      }
      tabSignin.addEventListener("click", () => setMode("signin"));
      tabSignup.addEventListener("click", () => setMode("signup"));

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        errEl.textContent = "";
        submitBtn.disabled = true;
        try {
          const email = document.getElementById("email").value.trim();
          const password = document.getElementById("password").value;
          const name = document.getElementById("name").value.trim();
          const endpoint = mode === "signup"
            ? "/api/auth/sign-up/email"
            : "/api/auth/sign-in/email";
          const payload = mode === "signup"
            ? { email, password, name: name || email.split("@")[0] }
            : { email, password };
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            errEl.textContent = data.message || "Authentication failed. Please check your credentials.";
            submitBtn.disabled = false;
            return;
          }
          // Resume OAuth authorize flow if query params are present.
          if (qs && qs.includes("client_id=")) {
            window.location.href = "/api/auth/oauth2/authorize" + qs;
          } else {
            window.location.href = "/";
          }
        } catch (err) {
          errEl.textContent = "Network error. Please try again.";
          submitBtn.disabled = false;
        }
      });
    </script>
  `;
  return renderShell("Sign in", body);
}

export function renderConsentPage(
  requestUrl: URL,
  details: {
    userEmail: string;
    orgName: string;
    role: string;
    clientId: string;
    scope: string;
    consentCode: string;
  },
): Response {
  const body = `
    <h1>Authorize MCP Client</h1>
    <p class="sub">An AI client is requesting access to your Stockroom workspace.</p>
    <div class="meta">
      <div><strong>Signed in as:</strong> ${escapeHtml(details.userEmail)}</div>
      <div><strong>Company:</strong> ${escapeHtml(details.orgName)} (${escapeHtml(details.role)})</div>
      <div><strong>Client:</strong> ${escapeHtml(details.clientId)}</div>
      <div><strong>Requested scopes:</strong> ${escapeHtml(details.scope || "openid profile email")}</div>
    </div>
    <button type="button" id="approve">Allow access</button>
    <button type="button" id="deny" class="secondary">Deny</button>
    <div class="error" id="err"></div>
    <script>
      const consentCode = ${JSON.stringify(details.consentCode)};
      const oauthQuery = ${JSON.stringify(requestUrl.search.slice(1))};
      const errEl = document.getElementById("err");

      async function submitConsent(accept) {
        errEl.textContent = "";
        try {
          const res = await fetch("/api/auth/oauth2/consent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              accept,
              consent_code: consentCode || undefined,
              oauth_query: oauthQuery || undefined,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            errEl.textContent = data.message || "Consent request failed.";
            return;
          }
          const target = data.redirectURI || data.uri || data.url;
          if (target) {
            window.location.href = target;
          } else {
            errEl.textContent = "Authorization completed, you can close this window.";
          }
        } catch (err) {
          errEl.textContent = "Network error while submitting consent.";
        }
      }

      document.getElementById("approve").addEventListener("click", () => submitConsent(true));
      document.getElementById("deny").addEventListener("click", () => submitConsent(false));
    </script>
  `;
  return renderShell("Authorize", body);
}
