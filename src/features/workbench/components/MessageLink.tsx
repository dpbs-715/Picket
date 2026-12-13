import { createContext, useContext } from 'react';
import type { CustomActionLink } from '../../../../shared/custom-action-protocol';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';

// Standalone cards (e.g. Create with Pi) do not have a run-scoped opener.
export type MessageLinkRoute = 'preview' | {
  published: CustomActionLink[];
  open(url: string): void;
  openingUrl?: string;
};
export const MessageLinkContext = createContext<MessageLinkRoute | undefined>(undefined);

function isHttpUrl(url: string) {
  if (!/^https?:\/\/[^/]/i.test(url) || /[\s\p{Cc}<>\\]/u.test(url)) return false;
  try {
    const parsed = new URL(url);
    return !!parsed.hostname && !parsed.username && !parsed.password;
  } catch { return false; }
}

export function MessageLink({ label, url, inline }: CustomActionLink & { inline?: boolean }) {
  const route = useContext(MessageLinkContext);
  if (!isHttpUrl(url)) return inline ? label : null;
  // Match the exact published URL; Rust still verifies the run and frozen checkout at click time.
  if (!route || (route !== 'preview' && !route.published.some((link) => link.url === url))) {
    return label === url ? url : `${label} (${url})`;
  }
  const opening = route !== 'preview' && route.openingUrl === url;
  const className = inline ? 'd2-md-link' : 'd2-pill d2-link-pill';
  const content = inline ? <>{label}{opening && <Spinner />}</> : (
    <>
      <span className="truncate">{label}</span>
      {opening ? <Spinner /> : <Icon name="arrowUpRight" />}
    </>
  );
  return route === 'preview' ? (
    <a className={className} href={url} target="_blank" rel="noopener noreferrer">{content}</a>
  ) : (
    <Button className={className} title={url} disabled={route.openingUrl !== undefined}
      aria-busy={opening || undefined} onClick={() => route.open(url)}>
      {content}
    </Button>
  );
}
