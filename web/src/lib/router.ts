import { useEffect, useState } from 'react';

/** Hash routing: the whole app is one static bundle, so deep links work without server rewrites. */
export interface Route {
  path: string;
  parts: string[];
}

function read(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const path = raw.split('?')[0] || '/';
  return { path, parts: path.split('/').filter(Boolean) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const navigate = (path: string) => {
  window.location.hash = path;
};
