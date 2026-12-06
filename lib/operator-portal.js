const htmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => value.replace(/[&<>"']/g, char => htmlCharacters[char]);

export function privateRouterAddress(value) {
  const address = typeof value === 'string' ? value.trim() : '';
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) return '';
  const parts = address.split('.').map(Number);
  const [one, two] = parts;
  return parts.every(part => part <= 255) && (one === 10 || one === 192 && two === 168 || one === 172 && two >= 16 && two <= 31)
    ? address : '';
}

export function ownerPortalConfig(value) {
  if (!value || typeof value.title !== 'string' || typeof value.welcome !== 'string') return null;
  const title = value.title.trim();
  const welcome = value.welcome.trim();
  if (!title || title.length > 70 || welcome.length > 180 || !/^#[0-9a-f]{6}$/i.test(value.color || '')) return null;
  const address = privateRouterAddress(value.address);
  if (value.address && !address) return null;
  return { title, welcome, color: value.color, market: value.market === true, address };
}

export function ownerPortalHtml(settings) {
  const config = ownerPortalConfig(settings);
  if (!config) throw new Error('Invalid portal settings.');
  const title = escapeHtml(config.title);
  const welcome = escapeHtml(config.welcome);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f6f2;color:#141c18;font:16px system-ui,sans-serif}main{width:min(85%,420px);padding:24px;background:#fff;border:1px solid #dce5dd;border-radius:16px;box-sizing:border-box}form,label{display:grid;gap:12px}input,button{font:inherit;padding:12px;border-radius:8px;border:1px solid #52645a}button{background:${config.color};border-color:currentColor;color:#fff}a{color:#0e533e}</style></head><body><main><h1>${title}</h1><p>${welcome}</p>
$(if error)<p role="alert">$(error)</p>$(endif)
$(if chap-id)
<form name="sendin" action="$(link-login-only)" method="post" style="display:none"><input type="hidden" name="username"><input type="hidden" name="password"><input type="hidden" name="dst" value="$(link-orig)"></form>
<script src="/md5.js"></script><script>function loginCode(){var code=document.login.username.value.trim();document.sendin.username.value=code;document.sendin.password.value=hexMD5('$(chap-id)'+code+'$(chap-challenge)');document.sendin.submit();return false}</script>
$(endif)
<form name="login" action="$(link-login-only)" method="post" $(if chap-id)onsubmit="return loginCode()"$(else)onsubmit="this.username.value=this.username.value.trim();this.password.value=this.username.value"$(endif)><input type="hidden" name="dst" value="$(link-orig)"><input type="hidden" name="password"><label>Voucher code<input name="username" required autocomplete="off" autocapitalize="characters"></label><button>Connect to Wi-Fi</button></form>
${config.market ? '<p><a href="https://www.africannetwork.com.ng/market">Find a Wi-Fi voucher</a></p>' : ''}</main></body></html>`;
}
