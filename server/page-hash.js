// A file name in a TakeLoop page address (#/review/<id>/<file>). encodeURIComponent leaves ! ' ( ) * as they are, which
// /api/show and the desktop window's --open check refuse ("final (2).mp4"); the review page decodes them all the same.
// No imports: the MCP process (tools-adopt.js) and the hub (autoopen.js) both use it.
export const pagePart = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
