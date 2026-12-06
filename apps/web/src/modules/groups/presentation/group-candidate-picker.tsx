import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button, Field, LoadingState } from '@sistema-voluntariado/ui';

import { GroupNotice } from './group-controls';
import { codeOf, useGroupRead, type GroupScreenProps } from './group-state';

export function GroupCandidatePicker({
  service,
  scope,
  onForbidden,
  canReadVolunteerRegistry,
  groupId,
  disabled,
  onAdd,
  onArchived,
}: GroupScreenProps & {
  readonly groupId: string;
  readonly disabled: boolean;
  readonly onAdd: (volunteerId: string) => void;
  readonly onArchived: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [search, setSearch] = useState({ value: '', request: 0 });
  const [volunteerId, setVolunteerId] = useState('');
  const listId = useId();
  const query = useGroupRead(
    [scope, groupId, 'candidates', search],
    () => service.searchCandidates(groupId, search.value),
    onForbidden,
    search.request > 0,
  );
  const options = query.data?.items ?? [];
  const error = query.error;
  useEffect(() => {
    if (codeOf(error) === 'group-archived') onArchived();
  }, [error, onArchived]);

  return (
    <section className="panel">
      <h3>{t('groups.addTitle')}</h3>
      <form
        className="search-row toolbar-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || (query.isFetching && search.value === text)) return;
          setVolunteerId('');
          setSearch((current) => ({
            value: text,
            request: current.request + 1,
          }));
        }}
      >
        <Field
          label={t('groups.candidateSearch')}
          name="candidateSearch"
          value={text}
          disabled={disabled}
          onChange={(event) => {
            setText(event.target.value);
            setVolunteerId('');
          }}
        />
        <Button type="submit" disabled={disabled}>
          {t('groups.searchAction')}
        </Button>
      </form>
      {query.isFetching ? (
        <LoadingState>{t('common.loading')}</LoadingState>
      ) : null}
      {query.error ? <GroupNotice code={codeOf(query.error)} /> : null}
      {query.data && !query.error && text === search.value ? (
        <>
          {options.length === 0 ? (
            <p>{t('groups.noCandidates')}</p>
          ) : (
            <form
              className="toolbar-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !disabled &&
                  !query.isFetching &&
                  options.some((row) => row.volunteerId === volunteerId)
                )
                  onAdd(volunteerId);
              }}
            >
              <div className="field">
                <label htmlFor={listId}>{t('groups.candidate')}</label>
                <select
                  id={listId}
                  value={volunteerId}
                  disabled={disabled}
                  onChange={(event) => {
                    setVolunteerId(event.target.value);
                  }}
                >
                  <option value="">{t('groups.selectCandidate')}</option>
                  {options.map((row) => (
                    <option key={row.volunteerId} value={row.volunteerId}>
                      {row.volunteerName} · {row.volunteerId}
                    </option>
                  ))}
                </select>
              </div>
              {volunteerId && canReadVolunteerRegistry ? (
                <Link
                  to={'/app/admin/volunteers/' + volunteerId}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('groups.verifyVolunteer')}
                </Link>
              ) : null}
              <Button
                type="submit"
                variant="primary"
                disabled={disabled || !volunteerId || query.isFetching}
              >
                {t('groups.add')}
              </Button>
            </form>
          )}
          {query.data.hasMore ? <p>{t('groups.moreCandidates')}</p> : null}
        </>
      ) : null}
    </section>
  );
}
