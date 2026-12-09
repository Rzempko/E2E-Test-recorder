import { useEffect, useState } from 'react';
import type { ConfigInfo, StoredFileInfo } from '../../../shared/types';
import { call } from '../api';
import { Alert, Card, Field, PageHeader } from '../components/ui';
import { EnvironmentsCard } from '../components/EnvironmentsCard';
import { SecretsCard } from '../components/SecretsCard';
import { FilesCard } from '../components/FilesCard';
import { SessionCard } from '../components/SessionCard';
import { useAction } from '../hooks/useAction';
import { useLookups } from '../hooks/useLookups';
import { pl } from '../i18n/pl';

export function SettingsPage({ onFilesChange }: { onFilesChange?: (files: StoredFileInfo[]) => void } = {}) {
  const [config, setConfig] = useState<ConfigInfo | null>(null);
  const action = useAction();
  const lookups = useLookups();

  useEffect(() => {
    void action.run(async () => setConfig(await call('config:get')));
  }, [action.run]);

  const choose = () =>
    void action.run(async () => {
      const result = await call('config:chooseDirectory');
      setConfig(result.config);
    });

  const reset = () => void action.run(async () => setConfig(await call('config:resetToDefault')));
  const relaunch = () => void action.run(() => call('app:relaunch'));

  const overridden = config?.source === 'cli' || config?.source === 'env';

  return (
    <div className="page">
      <PageHeader title={pl.settings.title} subtitle={pl.settings.subtitle} />
      {action.error ? (
        <Alert tone="error" onClose={() => action.setError(null)}>
          {action.error}
        </Alert>
      ) : null}
      {config?.warning ? <Alert tone="warn">{config.warning}</Alert> : null}

      <SessionCard />
      <EnvironmentsCard environments={lookups.environments} onChange={() => void lookups.refresh()} />
      <SecretsCard secrets={lookups.secrets} onChange={lookups.setSecrets} />
      <FilesCard files={lookups.files} onChange={(files) => { lookups.setFiles(files); onFilesChange?.(files); }} />

      {config ? (
        <>
          <Card title={pl.settings.configDir}>
            <p className="hint">{pl.settings.configDirHelp}</p>
            <dl className="fields">
              <Field label={pl.settings.current}>
                <span className="mono break">{config.configDir}</span>
              </Field>
              <Field label={pl.settings.source}>{pl.settings.sources[config.source]}</Field>
              <Field label={pl.settings.defaultDir}>
                <span className="mono break">{config.defaultDir}</span>
              </Field>
            </dl>
            {overridden ? <Alert tone="info">{pl.settings.overrideWarning}</Alert> : null}
            {config.pendingDir ? (
              <Alert tone="warn">
                {pl.settings.pending} <span className="mono">{config.pendingDir}</span>
              </Alert>
            ) : null}
            <div className="row">
              <button type="button" className="btn" disabled={action.busy} onClick={choose}>
                {pl.settings.choose}
              </button>
              <button
                type="button"
                className="btn"
                disabled={action.busy || (config.source === 'default' && !config.pendingDir)}
                onClick={reset}
              >
                {pl.settings.reset}
              </button>
              {config.pendingDir ? (
                <button type="button" className="btn btn-primary" disabled={action.busy} onClick={relaunch}>
                  {pl.settings.relaunch}
                </button>
              ) : null}
            </div>
          </Card>

          <Card title={pl.settings.paths}>
            <dl className="fields">
              <Field label={pl.settings.profilePath}>
                <span className="mono break">{config.paths.browserProfile}</span>
              </Field>
              <Field label={pl.settings.databasePath}>
                <span className="mono break">{config.paths.database}</span>
              </Field>
              <Field label={pl.settings.reportsPath}>
                <span className="mono break">{config.paths.reports}</span>
              </Field>
              <Field label="Wersja aplikacji">
                <span className="mono">{config.appVersion}</span>
              </Field>
            </dl>
          </Card>
        </>
      ) : null}
    </div>
  );
}
