/** The server only touches node:path to serve static files and to default a database path. Neither happens in the browser. */
const join = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');
const path = {
  sep: '/',
  join,
  resolve: (...parts: string[]) => join('/', ...parts),
  dirname: (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/'))) || '/',
  extname: (p: string) => {
    const m = /\.[^./]+$/.exec(p);
    return m ? m[0] : '';
  },
};
export default path;
export const { sep, resolve, dirname, extname } = path;
export { join };
