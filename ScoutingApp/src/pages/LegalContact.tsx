import { AUTHOR_NAME, AUTHOR_SITE_URL, LEGAL_CONTACT_LABEL, LEGAL_CONTACT_URL } from './legalContent';

export function ContactLink() {
  return <a href={LEGAL_CONTACT_URL} target="_blank" rel="noopener noreferrer">{LEGAL_CONTACT_LABEL}</a>;
}

export function BuiltBy() {
  return (
    <p>
      FRCMOB is built and maintained by{' '}
      <a href={AUTHOR_SITE_URL} target="_blank" rel="noopener noreferrer">{AUTHOR_NAME}</a>.
    </p>
  );
}
