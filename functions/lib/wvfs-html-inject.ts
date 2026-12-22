// Rewrites a game's entry HTML for execution under the WVFS prefix: local
// absolute paths become base-relative, and the compatibility shims (storage,
// cookies, image CORS, audio mute, capture) are injected before game scripts.
// Split from wvfs-zip-server.ts to respect the file-size ratchet.
import { GAME_AUDIO_MUTE_RUNTIME } from '../../sandbox/zip-preview-protocol.js';
import { CAPTURE_BRIDGE_IIFE } from '../../shared/capture-bridge.generated.ts';
import { createWvfsCookieCompatScript } from './wvfs-cookie-compat.ts';
import { createWvfsImageCorsCompatScript } from './wvfs-image-cors.ts';

function rewriteLocalAbsolutePaths(htmlContent: string): string {
  htmlContent = htmlContent.replace(/(?:(?:src|href)\s*=\s*['"])(\/[^'"]+)(['"])/gi, (match, path, quote) => {
    if (
      path.startsWith('/') &&
      !path.startsWith('//') &&
      !path.startsWith('/https:') &&
      !path.startsWith('/http:') &&
      !path.startsWith('/data:') &&
      !path.startsWith('/blob:') &&
      !path.startsWith('/mailto:') &&
      !path.startsWith('/tel:')
    ) {
      return match.replace(path, path.substring(1));
    }
    return match;
  });

  htmlContent = htmlContent.replace(/srcset\s*=\s*['"]([^'"]+)['"]/gi, (match, value) => {
    const newValue = value.split(',').map((part: string) => {
      const trimmed = part.trim();
      const [url, ...descriptor] = trimmed.split(/\s+/);
      if (
        url.startsWith('/') &&
        !url.startsWith('//') &&
        !url.startsWith('/https:') &&
        !url.startsWith('/http:') &&
        !url.startsWith('/data:') &&
        !url.startsWith('/blob:')
      ) {
        return [url.substring(1), ...descriptor].join(' ');
      }
      return trimmed;
    });
    return `srcset="${newValue}"`;
  });

  htmlContent = htmlContent.replace(/url\(\s*['"]?\/([^'")\s]+)['"]?\s*\)/gi, (match, path) => {
    if (
      !path.startsWith('/') &&
      !path.startsWith('//') &&
      !path.startsWith('https:') &&
      !path.startsWith('http:') &&
      !path.startsWith('data:') &&
      !path.startsWith('blob:')
    ) {
      return `url("${path}")`;
    }
    return match;
  });

  return htmlContent;
}

export function injectBaseTag(htmlContent: string, postId: string, subPath: string = '', cacheKey?: string): string {
  // #92: postId/subPath land inside an HTML attribute. Identifiers are
  // server-minted, but a hostile value must never break out of the quote or
  // smuggle String.replace $-patterns into the replacement string.
  const safeId = /^[A-Za-z0-9_-]{1,128}$/.test(postId) ? postId : 'invalid';
  const safeSub = /^[A-Za-z0-9_.\/\-]{0,256}$/.test(subPath) ? subPath.replace(/\$+/g, '') : '';
  // Pin the archive revision as a path segment, not a query: a query on <base>
  // is dropped when a normal relative URL is resolved (per the URL spec), while
  // a path segment is inherited by every sub-resource, including CSS url()s.
  // The sandbox worker strips `__wvfs__<etag>/` before resolving the file and
  // uses it to mark those responses immutable (see cacheWvfsResponse).
  const revision = cacheKey ? `__wvfs__${encodeURIComponent(cacheKey).slice(0, 160)}/` : '';
  const baseUrl = `/api/wvfs-zip/${safeId}/${revision}${safeSub}`;
  // ZIP games run with an opaque origin, so storage/cookie getters throw and
  // no-CORS images taint canvases. Seed compatibility shims before game scripts;
  // storage writes still relay to the trusted sandbox-origin broker.
  const storageCompatScript = `<script>(function(){var prefix='FLAXIA_STORAGE_V1:';var initial={};try{if(window.name.indexOf(prefix)===0)initial=JSON.parse(window.name.slice(prefix.length))||{}}catch{}try{window.name=''}catch{}function makeStorage(seed,persistent){var values=new Map(Object.entries(seed));function relay(operation,key,value){if(!persistent)return;try{window.parent.postMessage({type:'FLAXIA_GAME_STORAGE_WRITE',operation:operation,key:key,value:value},'*')}catch{}}return{get length(){return values.size},key:function(index){return Array.from(values.keys())[index]??null},getItem:function(key){key=String(key);return values.has(key)?values.get(key):null},setItem:function(key,value){key=String(key);value=String(value);values.set(key,value);relay('set',key,value)},removeItem:function(key){key=String(key);values.delete(key);relay('remove',key)},clear:function(){values.clear();relay('clear')}}}try{Object.defineProperty(window,'localStorage',{configurable:true,value:makeStorage(initial,true)})}catch{}try{Object.defineProperty(window,'sessionStorage',{configurable:true,value:makeStorage({},false)})}catch{}})();</script>`;
  const imageCorsCompatScript = `<script>${createWvfsImageCorsCompatScript(baseUrl)}</script>`;
  const cookieCompatScript = `<script>${createWvfsCookieCompatScript()}</script>`;
  const audioMuteScript = `<script>${GAME_AUDIO_MUTE_RUNTIME}</script>`;
  const captureScript = `<script>${CAPTURE_BRIDGE_IIFE}</script>`;
  const injectedScripts = `${storageCompatScript}\n  ${cookieCompatScript}\n  ${imageCorsCompatScript}\n  ${audioMuteScript}\n  ${captureScript}`;

  htmlContent = rewriteLocalAbsolutePaths(htmlContent);

  if (/<head\b[^>]*>/i.test(htmlContent)) {
    return htmlContent.replace(/(<head\b[^>]*>)/i, `$1\n  <base href="${baseUrl}">\n  ${injectedScripts}`);
  } else if (htmlContent.includes('<meta charset')) {
    return htmlContent.replace(/(<meta charset[^>]*>)/i, `$1\n  <base href="${baseUrl}">\n  ${injectedScripts}`);
  } else {
    return `<base href="${baseUrl}">\n${injectedScripts}\n${htmlContent}`;
  }
}
