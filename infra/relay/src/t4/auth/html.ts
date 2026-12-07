function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function pageShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: Canvas; color: CanvasText; }
  .card { width: 100%; max-width: 420px; border: 1px solid color-mix(in srgb, CanvasText 14%, transparent); border-radius: 16px; padding: 24px; box-shadow: 0 12px 32px color-mix(in srgb, CanvasText 8%, transparent); }
  h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; }
  p { margin: 0 0 16px; font-size: 14px; line-height: 1.5; opacity: 0.82; }
  .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: color-mix(in srgb, CanvasText 8%, transparent); word-break: break-all; }
  .code { font-size: 24px; letter-spacing: 0.14em; font-weight: 700; text-align: center; padding: 12px; border-radius: 10px; background: color-mix(in srgb, CanvasText 7%, transparent); margin: 12px 0 18px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  input[type="text"] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); background: transparent; color: inherit; font-size: 16px; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 12px; }
  .actions { display: flex; gap: 10px; margin-top: 18px; }
  button, a.btn { flex: 1; display: inline-flex; justify-content: center; align-items: center; padding: 10px 14px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; border: 1px solid transparent; }
  .primary { background: #2563eb; color: #fff; }
  .secondary { background: transparent; color: inherit; border-color: color-mix(in srgb, CanvasText 20%, transparent); }
</style>
</head>
<body>
  <main class="card">${body}</main>
</body>
</html>`;
}

export function renderAuthErrorHtml(input: {
  readonly title: string;
  readonly message: string;
}): string {
  return pageShell(
    input.title,
    `<h1>${escapeHtml(input.title)}</h1><p>${escapeHtml(input.message)}</p>`,
  );
}

export function renderWebConsentHtml(input: {
  readonly actionPath: string;
  readonly flowId: string;
  readonly consentToken: string;
  readonly targetOrigin: string;
  readonly email: string;
}): string {
  return pageShell(
    "Confirm T4 Connect sign-in",
    `<h1>Continue to T4 Connect?</h1>
<p>Signed in as <strong>${escapeHtml(input.email)}</strong>. Confirm that you want to sign in to:</p>
<div class="pill">${escapeHtml(input.targetOrigin)}</div>
<form method="POST" action="${escapeHtml(input.actionPath)}">
  <input type="hidden" name="flow_id" value="${escapeHtml(input.flowId)}" />
  <input type="hidden" name="consent_token" value="${escapeHtml(input.consentToken)}" />
  <div class="actions">
    <button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
    <button type="submit" name="decision" value="approve" class="primary">Continue</button>
  </div>
</form>`,
  );
}

export function renderDeviceVerifyStartHtml(input: {
  readonly actionPath: string;
  readonly prefilledCode: string;
  readonly errorMessage?: string;
}): string {
  const err = input.errorMessage
    ? `<p style="color:#dc2626;opacity:1;">${escapeHtml(input.errorMessage)}</p>`
    : "";
  return pageShell(
    "Authorize T4 Connect CLI",
    `<h1>Authorize T4 Connect CLI</h1>
<p>Enter the code shown in your terminal, then sign in with Google to approve this device.</p>
${err}
<form method="GET" action="${escapeHtml(input.actionPath)}">
  <input type="text" name="user_code" value="${escapeHtml(input.prefilledCode)}" placeholder="XXXX-XXXX" autocomplete="off" required />
  <input type="hidden" name="start_google" value="1" />
  <div class="actions">
    <button type="submit" class="primary">Continue with Google</button>
  </div>
</form>`,
  );
}

export function renderDeviceApproveHtml(input: {
  readonly actionPath: string;
  readonly flowId: string;
  readonly consentToken: string;
  readonly userCode: string;
  readonly email: string;
  readonly deviceLabel: string | null;
}): string {
  const labelLine = input.deviceLabel
    ? `<p>Device: <span class="pill">${escapeHtml(input.deviceLabel)}</span></p>`
    : "";
  return pageShell(
    "Approve CLI Sign-in",
    `<h1>Approve CLI device?</h1>
<p>Signed in as <strong>${escapeHtml(input.email)}</strong>. Confirm the code matches your terminal:</p>
<div class="code">${escapeHtml(input.userCode)}</div>
${labelLine}
<form method="POST" action="${escapeHtml(input.actionPath)}">
  <input type="hidden" name="flow_id" value="${escapeHtml(input.flowId)}" />
  <input type="hidden" name="consent_token" value="${escapeHtml(input.consentToken)}" />
  <div class="actions">
    <button type="submit" name="decision" value="deny" class="secondary">Deny</button>
    <button type="submit" name="decision" value="approve" class="primary">Approve</button>
  </div>
</form>`,
  );
}

export function renderDeviceVerifyDoneHtml(input: {
  readonly approved: boolean;
  readonly userCode: string;
}): string {
  return pageShell(
    input.approved ? "CLI authorized" : "Authorization denied",
    input.approved
      ? `<h1>CLI authorized</h1><p>Device code <span class="pill">${escapeHtml(input.userCode)}</span> has been approved. You can close this tab and return to your terminal.</p>`
      : `<h1>Authorization denied</h1><p>Device code <span class="pill">${escapeHtml(input.userCode)}</span> was rejected. You can close this tab.</p>`,
  );
}
