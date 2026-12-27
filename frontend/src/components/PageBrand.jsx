import { useState } from 'react';
import { Link } from 'react-router-dom';
import { accentColours } from '../utils/accent';

// The top of a public page: the owner's logo when set, otherwise PulseIQ.
export default function PageBrand({ page }) {
  const [failed, setFailed] = useState(null);
  const { accent, link } = accentColours(page?.accent_color);
  const logo = page?.logo_url && page.logo_url !== failed ? page.logo_url : null;

  return (
    <div className="mb-10 flex flex-wrap items-center justify-between gap-4 border-t-4 pt-4" style={{ borderColor: accent }}>
      {logo ? (
        <img src={logo} alt={`${page.title} logo`} referrerPolicy="no-referrer"
          className="max-h-10 max-w-[12rem] object-contain" onError={() => setFailed(logo)} />
      ) : (
        <Link to="/" className="text-xl font-bold tracking-tight" style={{ color: link }}>
          PulseIQ
        </Link>
      )}
      <div className="flex items-center gap-4 text-sm">
        {page?.support_url && (
          <a href={page.support_url} target="_blank" rel="noreferrer" className="underline" style={{ color: link }}>
            Contact support
          </a>
        )}
        <span className="text-gray-400">System status</span>
      </div>
    </div>
  );
}
