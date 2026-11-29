import { Link } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export default function NotFound() {
  useDocumentTitle('Page not found');
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader eyebrow="Error 404" title="This page doesn't exist">
        The address may be mistyped, or the page may have moved.
      </PageHeader>
      <Link to="/" className="inline-flex items-center rounded-md bg-gold px-4 py-2.5 text-sm font-medium text-onyx transition-colors hover:bg-gold-light">
        Go to the dashboard
      </Link>
    </div>
  );
}
