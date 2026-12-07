// wland's compositor wasm, handed to the SDK as a URL (Vite emits the asset).
declare module 'wland/wland.wasm?url' {
  const url: string;
  export default url;
}

// wterm's terminal stylesheet (a package export without a type declaration).
declare module '@wterm/dom/css';
