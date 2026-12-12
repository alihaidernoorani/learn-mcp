// The two pages the OAuth flow sends people to. They are plain HTML with a
// little JavaScript that calls Better Auth's own endpoints under /api/auth.
//
// Better Auth sends the browser here with a signed copy of the app's request
// in the URL (the "oauth_query"). Each page passes it back, so after signing
// in or approving, Better Auth knows which app to return to, and can check
// that nobody changed the request on the way.

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; } label { display: block; margin: .8rem 0 .2rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .6rem 1rem; cursor: pointer; }
  .muted { color: #666; font-size: .9rem; } .error { color: #b00020; }
`;

// The signed part of the page's query string, as Better Auth's own client sends it.
const OAUTH_QUERY_JS = `
  function oauthQuery() {
    const params = new URLSearchParams(location.search);
    const signed = new Set(params.getAll("ba_param"));
    const out = new URLSearchParams();
    for (const [k, v] of params) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
    return out.toString();
  }
  async function post(path, body) {
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, oauth_query: oauthQuery() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong. Try again.");
    return data;
  }
  function go(data) { if (data.url) location.href = data.url; }
`;

function page(title: string, body: string, script: string) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body>${body}<script>${OAUTH_QUERY_JS}${script}</script></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        // The page may not be shown inside another site's frame (clickjacking).
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'",
      },
    },
  );
}

export function signInPage() {
  return page(
    "Sign in to Stockroom notes",
    `<h1>Sign in to Stockroom notes</h1>
     <form id="f">
       <label id="name-label" hidden>Name <input id="name" autocomplete="name"></label>
       <label>Email <input id="email" type="email" required autocomplete="email"></label>
       <label>Password <input id="password" type="password" required minlength="8" autocomplete="current-password"></label>
       <button id="submit" type="submit">Sign in</button>
       <p class="error" id="error"></p>
     </form>
     <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>`,
    `
    let signUp = false;
    document.getElementById("toggle").onclick = (e) => {
      e.preventDefault();
      signUp = !signUp;
      document.getElementById("name-label").hidden = !signUp;
      document.getElementById("submit").textContent = signUp ? "Create account" : "Sign in";
      e.target.textContent = signUp ? "Already have an account? Sign in" : "New here? Create an account";
    };
    document.getElementById("f").onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById("email").value;
      const password = document.getElementById("password").value;
      try {
        const data = signUp
          ? await post("/sign-up/email", { email, password, name: document.getElementById("name").value || email })
          : await post("/sign-in/email", { email, password });
        go(data);
      } catch (err) { document.getElementById("error").textContent = err.message; }
    };`,
  );
}

export function consentPage() {
  return page(
    "Allow access?",
    `<h1>Allow access?</h1>
     <p><b id="client">An app</b> wants to use your Stockroom notes, as you, for your company.</p>
     <p class="muted">Permissions asked for: <span id="scopes"></span></p>
     <p class="muted">If you allow, you'll be sent back to <b id="return-to">the app</b>. Only allow if that's the app you're connecting.</p>
     <button id="allow">Allow</button> <button id="deny">Deny</button>
     <p class="error" id="error"></p>`,
    `
    const params = new URLSearchParams(location.search);
    document.getElementById("client").textContent = params.get("client_id") || "An app";
    document.getElementById("scopes").textContent = (params.get("scope") || "").split(" ").join(", ");
    // Where the app gets sent after you answer. An app that registered itself
    // can call itself anything, but it can't hide this address: Better Auth
    // only sends you back to an address the app registered, and checks the
    // signed request, so this is where the code really goes.
    try { document.getElementById("return-to").textContent = new URL(params.get("redirect_uri")).host; } catch {}
    async function answer(accept) {
      try { go(await post("/oauth2/consent", { accept })); }
      catch (err) { document.getElementById("error").textContent = err.message; }
    }
    document.getElementById("allow").onclick = () => answer(true);
    document.getElementById("deny").onclick = () => answer(false);`,
  );
}
