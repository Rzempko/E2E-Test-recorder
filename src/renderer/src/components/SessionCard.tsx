import { useState } from 'react';
import type { SessionState, SessionStatus } from '../../../shared/types';
import { call } from '../api';
import { useAction } from '../hooks/useAction';
import { pl } from '../i18n/pl';
import { Alert, Badge, Card, Field, type Tone } from './ui';

const sessionTone: Record<SessionState, Tone> = { active: 'ok', none: 'warn', browserStopped: 'neutral', noPage: 'neutral' };

/** Sesja testowanego systemu (cookies przeglądarki osadzonej). */
export function SessionCard() {
  const [session, setSession] = useState<SessionStatus | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const action = useAction();

  return (
    <Card
      title={pl.session.card}
      actions={
        session ? <Badge tone={sessionTone[session.state]}>{pl.session.states[session.state]}</Badge> : <Badge tone="neutral">{pl.session.notChecked}</Badge>
      }
    >
      <dl className="fields">
        <Field label={pl.session.domain}>
          <span className="mono">{session?.origin ?? pl.browser.none}</span>
        </Field>
        <Field label={pl.session.cookies}>{session ? session.cookieCount : pl.browser.none}</Field>
        <Field label={pl.session.checkedAt}>{session ? new Date(session.checkedAt).toLocaleTimeString('pl-PL') : pl.browser.none}</Field>
      </dl>
      {action.error ? (
        <Alert tone="error" onClose={() => action.setError(null)}>
          {action.error}
        </Alert>
      ) : null}
      {info ? (
        <Alert tone="info" onClose={() => setInfo(null)}>
          {info}
        </Alert>
      ) : null}
      <div className="row">
        <button type="button" className="btn" disabled={action.busy} onClick={() => void action.run(async () => setSession(await call('session:check')))}>
          {pl.session.check}
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const { cleared } = await call('session:clearProfile');
              if (cleared) {
                setSession(null);
                setInfo(pl.session.cleared);
              }
            })
          }
        >
          {pl.session.clear}
        </button>
      </div>
      <p className="hint">{pl.session.explain} {pl.browser.loginHint}</p>
    </Card>
  );
}
