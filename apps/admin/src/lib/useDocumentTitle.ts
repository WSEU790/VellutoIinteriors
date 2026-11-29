import { useEffect } from 'react';

const SUFFIX = 'Velluto Growth Engine';

export function useDocumentTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${SUFFIX}` : SUFFIX;
  }, [title]);
}
