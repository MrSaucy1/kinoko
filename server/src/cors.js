// A Chromecast plays from a page of Google's, so it may only read our streams
// when they say so. That is allowed for the media routes alone, where a ticket
// or session id in the address is the credential; everything that works with a
// signed-in account stays closed to other sites.
const MEDIA = /^\/api\/(?:peer\/\d+\/[\w-]+\/)?(?:stream|hls|subs|music\/stream)\/[^/?]+/;
export const isMediaUrl = (url) => MEDIA.test(url);

export function mediaCors(req, reply, done) {
  if (!isMediaUrl(req.url)) return done();
  reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Type');
  if (req.method === 'OPTIONS') {
    reply.header('Access-Control-Allow-Methods', 'GET, HEAD').header('Access-Control-Allow-Headers', 'Range, Content-Type, Accept-Encoding').header('Access-Control-Max-Age', '86400').code(204).send();
    return undefined;
  }
  return done();
}
