// Trusted sandbox-origin shell for Theia HTML previews (OpenUI HtmlView and
// Markdown HTML blocks). Receives model HTML from the Flaxia parent via
// postMessage and renders it in a nested `sandbox="allow-scripts"` iframe with
// upstream HtmlView's strict meta CSP, REPORTER auto-height and STAY links.
// The nested frame keeps an opaque origin and is never granted same-origin access.

const content = document.getElementById('content');

const HTML_PREVIEW_MESSAGE = 'THEIA_HTML_PREVIEW';
const SCHEME_MESSAGE = 'openui-intelligent-html-view-scheme';
const MEASURE_MESSAGE = 'openui-intelligent-html-view-measure';
const HEIGHT_MESSAGE = 'openui-intelligent-html-view-height';

const CDNS = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh';

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
  'font-src https://fonts.gstatic.com data:',
  'img-src data: blob: https:',
  'media-src data: blob:',
  `connect-src ${CDNS}`,
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

// Reports the content height to the parent, again when asked, so the view fits the page.
const REPORTER = `<script>(function(){var last=0,vh=0,over=null,walked=false,grew=false,seen=innerHeight;function size(){return Math.ceil(document.documentElement.getBoundingClientRect().height)}function fit(){[document.documentElement,document.body].forEach(function(x){if(x){x.style.setProperty("min-height","0","important");x.style.setProperty("height","auto","important")}});if(walked)return;walked=true;var v=innerHeight;[].forEach.call(document.querySelectorAll("body *"),function(x){var c=getComputedStyle(x);if(Math.abs(parseFloat(c.minHeight)-v)<=1||Math.abs(parseFloat(c.height)-v)<=1)x.style.setProperty("box-sizing","border-box","important")})}function send(){if(!innerHeight)return addEventListener("resize",send,{once:true});var h=size(),v=innerHeight,o=h-v,tied=(grew||v!==seen)&&o>1&&over!==null&&v!==vh&&Math.abs(o-over)<=1;grew=false;seen=v;vh=v;over=o;if(tied){fit();h=size();if(h>=last)return}if(Math.abs(h-last)>1){last=h;parent.postMessage({type:"openui-intelligent-html-view-height",height:h},"*")}}addEventListener("message",function(e){if(e.source!==parent)return;if(e.data==="openui-intelligent-html-view-measure"){last=0;send()}else if(e.data&&e.data.type==="openui-intelligent-html-view-scheme")document.querySelector("style").sheet.cssRules[0].style.colorScheme=e.data.scheme});function mark(){grew=size()>last+1;seen=innerHeight}addEventListener("resize",mark);addEventListener("load",function(){send();setTimeout(function(){removeEventListener("resize",mark);addEventListener("resize",mark)})});new ResizeObserver(send).observe(document.documentElement);send()})()</script>`;

// Links and refresh tags would swap the page; in a srcdoc frame even "#" loads the app's URL.
const STAY = `<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href],area[href]"),h=a?a.getAttribute("href").trim():"";if(!a||/^javascript:/i.test(h))return;e.preventDefault();if(h[0]==="#"){var t=document.getElementById(h.slice(1));if(location.hash===h&&t)t.scrollIntoView();else location.hash=h.slice(1)}},true)</script>`;

const REFRESH = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b[^>]*>/gi;

function documentFor(html, scheme) {
  // The policy comes first, so it covers everything in the model's markup.
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:${scheme}}html,body{margin:0}body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>${REPORTER}${STAY}${html.replace(REFRESH, '')}`;
}

function isAllowedParentOrigin(origin) {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:') {
      return parsed.hostname === 'flaxia.app' || parsed.hostname.endsWith('.pages.dev');
    }
    return (
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(parsed.hostname) &&
      ['5173', '8787', '8788'].includes(parsed.port)
    );
  } catch {
    return false;
  }
}

function finiteNumericData(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(([, entry]) => typeof entry === 'number' && Number.isFinite(entry));
  return entries.length ? Object.fromEntries(entries) : null;
}

let inner = null;
let current = { html: null, scheme: 'light', data: null };

function postToInner(message) {
  try {
    inner?.contentWindow?.postMessage(message, '*');
  } catch {
    // The nested frame is not ready yet; its load handler resends scheme/data.
  }
}

function sendScheme(scheme) {
  postToInner({ type: SCHEME_MESSAGE, scheme });
}

function sendData(data) {
  if (data) postToInner(data);
}

function ensureInner() {
  if (inner) return inner;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', 'fullscreen');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:transparent;';
  frame.addEventListener('load', () => {
    sendScheme(current.scheme);
    sendData(current.data);
  });
  inner = frame;
  content.appendChild(frame);
  return frame;
}

function sameData(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

window.addEventListener('message', (event) => {
  if (event.source !== window.parent || window.parent === window) return;
  if (!isAllowedParentOrigin(event.origin)) return;

  if (event.data === MEASURE_MESSAGE) {
    postToInner(MEASURE_MESSAGE);
    return;
  }

  const message = event.data;
  if (!message || typeof message !== 'object' || message.type !== HTML_PREVIEW_MESSAGE) return;
  if (typeof message.html !== 'string') return;

  const html = message.html;
  const scheme = message.scheme === 'dark' ? 'dark' : 'light';
  const data = finiteNumericData(message.data);

  if (!inner) {
    current = { html, scheme, data };
    const frame = ensureInner();
    frame.srcdoc = documentFor(html, scheme);
    return;
  }

  const htmlChanged = current.html !== html;
  const schemeChanged = current.scheme !== scheme;
  const dataChanged = !sameData(current.data, data);
  current = { html, scheme, data };

  if (htmlChanged) {
    inner.srcdoc = documentFor(html, scheme);
    return;
  }
  if (schemeChanged) sendScheme(scheme);
  if (dataChanged) sendData(data);
});

window.addEventListener('message', (event) => {
  if (!inner || event.source !== inner.contentWindow) return;
  const payload = event.data;
  if (!payload || typeof payload !== 'object' || payload.type !== HEIGHT_MESSAGE) return;
  if (typeof payload.height !== 'number' || !Number.isFinite(payload.height)) return;
  try {
    window.parent.postMessage({ type: HEIGHT_MESSAGE, height: payload.height }, '*');
  } catch {
    // Parent went away while the nested document resized.
  }
});
