(() => {
  "use strict";

  if (window.top !== window.self) {
    document.body.textContent = "Open this page directly.";
    return;
  }

  const pageUrl = new URL(window.location.href);

  function hasAuthError(url) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    return url.searchParams.has("error") || url.searchParams.has("error_code") ||
      fragment.has("error") || fragment.has("error_code");
  }

  if (document.body.hasAttribute("data-entry")) {
    // An invitation confirms the email at Supabase before sending the browser here.
    if (hasAuthError(pageUrl)) {
      window.history.replaceState(null, "", pageUrl.pathname);
      const message = document.getElementById("entry-message");
      message.textContent = "The invitation could not be opened. Request a new invitation.";
      message.hidden = false;
      return;
    }
    window.location.replace(new URL("./oauth/consent/", pageUrl).href);
    return;
  }

  const projectUrl = "https://nbakttrddaaoyxdotsnh.supabase.co";
  const publishableKey = "sb_publishable_l9HVEjgaj4f_h-KNC-YLZQ_bKI9ybLH";
  const pendingKey = "open-brain-consent-pending";
  const consentUrl = new URL("./", pageUrl);
  const authorizationIdPattern = /^[a-z2-7]{32}$/;
  const elements = Object.fromEntries([
    "sign-in", "email-form", "email", "send-link", "consent",
    "requesting-client", "redirect-uri", "scopes", "no-scopes", "approve", "deny", "status",
  ].map(id => [id, document.getElementById(id)]));

  function showStatus(message, error = false) {
    elements.status.textContent = message;
    elements.status.dataset.error = String(error);
  }

  function takePendingRequest() {
    const stored = localStorage.getItem(pendingKey);
    localStorage.removeItem(pendingKey);
    const pending = stored ? JSON.parse(stored) : null;
    return pending && pending.expiresAt > Date.now() && typeof pending.id === "string" && authorizationIdPattern.test(pending.id)
      ? pending.id
      : null;
  }

  function chatGPTCallback(redirectUrl) {
    const target = new URL(redirectUrl);
    const supportedPath = target.pathname === "/connector_platform_oauth_redirect" ||
      /^\/connector\/oauth\/[^/]+$/.test(target.pathname);
    if (target.origin !== "https://chatgpt.com" || !supportedPath) {
      throw new Error("Unexpected OAuth redirect.");
    }
    return target.href;
  }

  async function showConsent(auth, authorizationId) {
    const { data, error } = await auth.oauth.getAuthorizationDetails(authorizationId);
    if (error || !data) {
      showStatus("This request is unavailable or has expired. Start again in ChatGPT.", true);
      return;
    }
    if (data.redirect_url) {
      showStatus("Returning to ChatGPT…");
      window.location.assign(chatGPTCallback(data.redirect_url));
      return;
    }

    chatGPTCallback(data.redirect_uri);
    elements["requesting-client"].textContent = data.client?.name || data.client?.id || "Unknown client";
    elements["redirect-uri"].textContent = data.redirect_uri;
    const scopes = (data.scope || "").split(/\s+/).filter(Boolean);
    const items = scopes.map(scope => {
      const item = document.createElement("li");
      item.textContent = scope;
      return item;
    });
    elements.scopes.replaceChildren(...items);
    elements["no-scopes"].hidden = scopes.length > 0;

    async function decide(approve) {
      elements.approve.disabled = true;
      elements.deny.disabled = true;
      try {
        const options = { skipBrowserRedirect: true };
        const result = approve
          ? await auth.oauth.approveAuthorization(authorizationId, options)
          : await auth.oauth.denyAuthorization(authorizationId, options);
        if (result.error || !result.data?.redirect_url) {
          throw new Error("Consent decision failed.");
        }
        showStatus("Returning to ChatGPT…");
        window.location.assign(chatGPTCallback(result.data.redirect_url));
      } catch {
        showStatus("Your decision could not be completed. Try again or restart from ChatGPT.", true);
        elements.approve.disabled = false;
        elements.deny.disabled = false;
      }
    }

    elements.approve.addEventListener("click", () => decide(true));
    elements.deny.addEventListener("click", () => decide(false));
    elements.consent.hidden = false;
    showStatus("");
  }

  function showSignIn(auth, authorizationId) {
    elements["sign-in"].hidden = false;
    elements["email-form"].addEventListener("submit", async event => {
      event.preventDefault();
      const sendButton = elements["send-link"];
      sendButton.disabled = true;
      showStatus("Sending…");

      try {
        if (authorizationId) {
          localStorage.setItem(pendingKey, JSON.stringify({
            id: authorizationId,
            expiresAt: Date.now() + 15 * 60 * 1000,
          }));
        } else {
          localStorage.removeItem(pendingKey);
        }

        const { error } = await auth.signInWithOtp({
          email: elements.email.value.trim(),
          options: { shouldCreateUser: false, emailRedirectTo: consentUrl.href },
        });
        if (error) {
          throw new Error("Sign-in link request failed.");
        }
        showStatus("Check your email. Open the link in this browser to continue.");
      } catch {
        localStorage.removeItem(pendingKey);
        showStatus("A sign-in link could not be sent. Check your email address and try again later.", true);
      } finally {
        sendButton.disabled = false;
      }
    });
  }

  async function start() {
    const requestedId = pageUrl.searchParams.get("authorization_id");
    if (requestedId !== null && !authorizationIdPattern.test(requestedId)) {
      showStatus("This consent link is invalid. Start again in ChatGPT.", true);
      return;
    }

    // Discard implicit invitation tokens and error fragments before the SDK reads the URL.
    const authError = hasAuthError(pageUrl);
    const hasCode = pageUrl.searchParams.has("code");
    if (pageUrl.hash || authError) {
      window.history.replaceState(null, "", pageUrl.pathname + (authError ? "" : pageUrl.search));
    }

    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) || !window.supabase) {
      showStatus("Sign-in is unavailable. Check the page configuration and reload.", true);
      return;
    }

    const { auth } = window.supabase.createClient(projectUrl, publishableKey, {
      auth: {
        flowType: "pkce",
        detectSessionInUrl: true,
        storageKey: "open-brain-consent-session",
      },
    });
    const pendingId = hasCode || authError ? takePendingRequest() : null;
    const authorizationId = requestedId || pendingId;
    const { data, error } = await auth.getSession();
    if (hasCode) {
      const cleanUrl = new URL(consentUrl);
      if (authorizationId && !authError && !error && data?.session) {
        cleanUrl.searchParams.set("authorization_id", authorizationId);
      }
      window.history.replaceState(null, "", cleanUrl.pathname + cleanUrl.search);
    }

    if (authError || (hasCode && (error || !data?.session))) {
      showSignIn(auth, authorizationId);
      showStatus("This sign-in link could not be used. Request a new link.", true);
    } else if (!data?.session) {
      showSignIn(auth, authorizationId);
      showStatus("");
    } else if (authorizationId) {
      await showConsent(auth, authorizationId);
    } else {
      showStatus("You’re signed in. Open the connection in ChatGPT to continue.");
    }
  }

  start().catch(() => showStatus("The consent page could not load. Try again from ChatGPT.", true));
})();
