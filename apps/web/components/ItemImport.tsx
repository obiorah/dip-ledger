'use client';

import { useState } from 'react';
import type { ImportCheck } from '../lib/setup';
import { api } from './api-client';
import { ImportResult } from './catalogue';
import { Card, LoadError, Loading } from './ui';
import { Outcome, saveFile, useData } from './useData';

/** SET-08: items from a spreadsheet, checked before anything is made. */
export function ItemImport({ onImported }: { onImported?: () => void }) {
  const { data, act, fail, message, loadFailed, reload } = useData(api.catalogueOptions);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  if (!data)
    return loadFailed ? (
      <Card>
        <LoadError onRetry={reload}>{message?.text ?? 'The import did not load.'}</LoadError>
      </Card>
    ) : (
      <Card>
        <Loading lines={3} label="Loading the import" />
      </Card>
    );
  if (!data.mayEdit)
    return (
      <Card title="Import">
        <p>Only the owner or the accountant imports items.</p>
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      <Card title="Import items" sub="From an Excel or CSV file, one row per item.">
        <ol className="counts">
          <li>
            <button
              type="button"
              className="btn alt"
              onClick={() =>
                void api
                  .importTemplate()
                  .then((blob) => saveFile('dip-ledger-items.xlsx', blob), fail)
              }
            >
              Download the template
            </button>{' '}
            and fill in one row per item.
          </li>
          <li>Choose the file (Excel or CSV) and check it. Nothing is created yet.</li>
          <li>When there are no errors, confirm the import.</li>
        </ol>
        <form
          className="form-row import-file"
          onSubmit={(event) => {
            event.preventDefault();
            if (!file) return;
            setCheck(null);
            void act(async () => setCheck(await api.checkImport(file)), 'File checked.');
          }}
        >
          <input
            className="grow"
            type="file"
            aria-label="File to import"
            required
            accept=".xlsx,.csv"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setCheck(null);
            }}
          />
          <button type="submit" className="btn">
            Check file
          </button>
        </form>
        {check && file ? (
          <div className="import-result">
            <ImportResult
              check={check}
              onConfirm={() =>
                void act(
                  () => api.importItems(file),
                  `${check.items} items imported${check.unpricedCount > 0 ? `, ${check.unpricedCount} without the price in the file` : ''}.`,
                ).then((ok) => {
                  if (!ok) return;
                  setCheck(null);
                  onImported?.();
                })
              }
            />
          </div>
        ) : null}
      </Card>
    </>
  );
}
