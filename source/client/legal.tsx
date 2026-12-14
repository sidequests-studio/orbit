import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { LEGAL_VERSION } from '../shared/legal';
import { api, post, put } from './api';
import { t } from './i18n';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { TextField } from './ui/TextField';
import copyright from './legal/copyright.md?raw';
import privacy from './legal/privacy.md?raw';
import terms from './legal/terms.md?raw';
import './legal.css';

// 0.82 (legal): the Terms of Service, Privacy Policy, copyright and abuse page and open-source notices — in Settings →
// Help, on the sign-up screen, once for accounts made before them, and at /terms, /privacy, /copyright and /licenses.

export type LegalDoc = 'terms' | 'privacy' | 'copyright' | 'licenses';
type LegalInfo = { version: string; operator: string | null; contact: string | null };

export const LEGAL_TITLES: Record<LegalDoc, string> = {
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
  copyright: 'Copyright and abuse',
  licenses: 'Open-source licenses',
};
const TEXTS: Record<Exclude<LegalDoc, 'licenses'>, string> = { terms, privacy, copyright };
const LICENSES_INTRO = `Orbit is free software: you can use, study, share and change it under the
[GNU Affero General Public License, version 3](https://www.gnu.org/licenses/agpl-3.0.html) (its full text is in
LICENSE.txt with the app). It comes with no warranty. The source code of the version this server runs is
available from {{operator}}: ask at {{contact}}. Orbit is built with the open-source parts below, each under its
own license.`;

/** The document a public address shows (/terms, /privacy, /copyright, /licenses), if any. */
export function legalDocAt(pathname: string): LegalDoc | null {
  const name = pathname.replace(/^\/+|\/+$/g, '');
  return Object.hasOwn(LEGAL_TITLES, name) ? (name as LegalDoc) : null;
}

const escapeMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, '\\$&');

/** The documents with this server's details: who runs it and where requests go (both set on the Owner page). */
export function fillLegal(text: string, info?: LegalInfo) {
  const contact = info?.contact;
  return text
    .replaceAll(
      '{{operator}}',
      info?.operator ? escapeMarkdown(info.operator) : 'whoever runs this Orbit server',
    )
    .replaceAll(
      '{{contact}}',
      !contact
        ? '(no contact address yet: ask the person who runs this server)'
        : contact.startsWith('https://')
          ? `<${contact}>`
          : `[${escapeMarkdown(contact)}](mailto:${contact})`,
    );
}

function useLegalInfo() {
  return useQuery({
    queryKey: ['legal-info'],
    queryFn: () => api<LegalInfo>('/auth/legal'),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

function LegalText({ doc, onOpen }: { doc: LegalDoc; onOpen: (doc: LegalDoc) => void }) {
  const info = useLegalInfo();
  if (doc === 'licenses') return <Licenses info={info.data} />;
  return (
    <div className="legal-doc">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            const inner = href?.startsWith('/') ? legalDocAt(href) : null;
            return inner ? (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  onOpen(inner);
                }}
              >
                {children}
              </a>
            ) : (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {fillLegal(TEXTS[doc], info.data)}
      </ReactMarkdown>
    </div>
  );
}

function Licenses({ info }: { info?: LegalInfo }) {
  // Written next to index.html at build time (scripts/third-party-notices.mjs).
  const notices = useQuery({
    queryKey: ['third-party-notices'],
    queryFn: async () => {
      const response = await fetch(new URL('third-party-notices.txt', document.baseURI));
      if (!response.ok) throw new Error('missing');
      return response.text();
    },
    staleTime: Infinity,
    retry: false,
  });
  return (
    <div className="legal-doc">
      {/* AGPL section 13: people using a server get an offer of its source code. */}
      <ReactMarkdown
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {fillLegal(LICENSES_INTRO, info)}
      </ReactMarkdown>
      {notices.data ? (
        <pre className="legal-notices">{notices.data}</pre>
      ) : (
        <p className="settings-help">{notices.isError ? 'Could not load the list.' : 'Loading…'}</p>
      )}
    </div>
  );
}

export function LegalDialog({
  doc,
  onChange,
}: {
  doc: LegalDoc | null;
  onChange: (doc: LegalDoc | null) => void;
}) {
  return (
    <Modal
      open={!!doc}
      onOpenChange={(open) => !open && onChange(null)}
      title={doc ? LEGAL_TITLES[doc] : ''}
      className="legal-dialog"
    >
      {doc && <LegalText doc={doc} onOpen={onChange} />}
    </Modal>
  );
}

function LegalLink({ doc, onOpen }: { doc: LegalDoc; onOpen: (doc: LegalDoc) => void }) {
  return (
    <button type="button" className="legal-link" onClick={() => onOpen(doc)}>
      {LEGAL_TITLES[doc]}
    </button>
  );
}

/** Above the sign-up button: pressing "Agree and create account" is agreeing. */
export function SignUpConsent() {
  const [doc, setDoc] = useState<LegalDoc | null>(null);
  return (
    <>
      <p className="legal-consent">
        By selecting <strong>Agree and create account</strong>, you agree to the{' '}
        <LegalLink doc="terms" onOpen={setDoc} /> and confirm you’ve read the{' '}
        <LegalLink doc="privacy" onOpen={setDoc} />.
      </p>
      <LegalDialog doc={doc} onChange={setDoc} />
    </>
  );
}

/** Once, for an account made before the Terms (or before they last changed). */
export function TermsNotice({ onSignOut }: { onSignOut: () => void }) {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ['legal-me'],
    queryFn: () => api<{ needed: boolean }>('/legal/me'),
    staleTime: Infinity,
    retry: false,
  });
  const [doc, setDoc] = useState<LegalDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!state.data?.needed) return null;
  const agree = async () => {
    setBusy(true);
    setError('');
    try {
      await post('/legal/accept', { version: LEGAL_VERSION });
      queryClient.setQueryData(['legal-me'], { needed: false });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Modal
        open
        onOpenChange={() => {}}
        title="Terms of Service and Privacy Policy"
        className="legal-notice"
      >
        <p>
          Orbit now has <LegalLink doc="terms" onOpen={setDoc} /> and a{' '}
          <LegalLink doc="privacy" onOpen={setDoc} />. They say what you may do here, what this server keeps
          about you and why, and your rights. Please read them.
        </p>
        <p className="settings-help">
          If you don’t agree, sign out and stop using this server. The person who runs it can delete your
          account.
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="settings-actions">
          <Button className="secondary-button" disabled={busy} onClick={onSignOut}>
            Sign out
          </Button>
          <Button className="primary-button" disabled={busy} onClick={() => void agree()}>
            Agree and continue
          </Button>
        </div>
      </Modal>
      <LegalDialog doc={doc} onChange={setDoc} />
    </>
  );
}

/** Settings → Help. */
export function LegalSettings() {
  const [doc, setDoc] = useState<LegalDoc | null>(null);
  return (
    <>
      <h3>{t('Legal')}</h3>
      <p className="settings-help">
        What you agreed to, what this server keeps about you, how to report copyright or abuse, and the
        open-source parts Orbit is built with.
      </p>
      <div className="report-actions report-actions-start">
        {(Object.keys(LEGAL_TITLES) as LegalDoc[]).map((item) => (
          <Button key={item} className="secondary-button" onClick={() => setDoc(item)}>
            {t(LEGAL_TITLES[item])}
          </Button>
        ))}
      </div>
      <LegalDialog doc={doc} onChange={setDoc} />
    </>
  );
}

/** Settings → Server owner: the name and contact the documents show. */
export function OwnerLegal() {
  const queryClient = useQueryClient();
  const info = useLegalInfo();
  const [draft, setDraft] = useState<{ operator: string; contact: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const shown = draft ?? { operator: info.data?.operator ?? '', contact: info.data?.contact ?? '' };
  const change = (field: 'operator' | 'contact', value: string) => {
    setMessage('');
    setDraft({ ...shown, [field]: value });
  };
  const save = async () => {
    setBusy(true);
    try {
      queryClient.setQueryData(['legal-info'], await put<LegalInfo>('/owner/legal', shown));
      setDraft(null);
      setMessage('Saved.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3>Legal details</h3>
      <p className="settings-help">
        Who runs this server and where people send legal, privacy and copyright requests. Both show in the
        Terms of Service and Privacy Policy (Help → Legal, and /terms and /privacy on this server’s address).
        The documents are a starting point, not legal advice: have a lawyer check them before you open the
        server to the public.
      </p>
      <section className="settings-card owner-legal" aria-label="Legal">
        <TextField
          label="WHO RUNS THIS SERVER"
          value={shown.operator}
          onChange={(value) => change('operator', value)}
          placeholder="Your name or your company’s"
          maxLength={100}
        />
        <TextField
          label="CONTACT FOR REQUESTS"
          value={shown.contact}
          onChange={(value) => change('contact', value)}
          placeholder="An email address or an https:// link"
          maxLength={200}
          verbatim
        />
        <div className="settings-actions">
          <Button className="secondary-button" disabled={busy || !draft} onClick={() => void save()}>
            Save
          </Button>
        </div>
        {message && (
          <p className="settings-help" role="status">
            {message}
          </p>
        )}
      </section>
    </>
  );
}

/** A public page: /terms, /privacy, /copyright or /licenses on the server's address (app stores link to them). */
export function LegalPage({ doc: first }: { doc: LegalDoc }) {
  const [doc, setDoc] = useState(first);
  return (
    <main className="legal-page">
      <h1>{LEGAL_TITLES[doc]}</h1>
      <LegalText
        doc={doc}
        onOpen={(next) => {
          history.pushState(null, '', `/${next}`);
          setDoc(next);
        }}
      />
    </main>
  );
}
