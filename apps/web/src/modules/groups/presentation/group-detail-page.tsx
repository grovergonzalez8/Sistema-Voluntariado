import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  Button,
  EmptyState,
  LoadingState,
  Notice,
  PageHeader,
  TableRegion,
} from '@sistema-voluntariado/ui';
import type { AppErrorCode, Result } from '@sistema-voluntariado/shared-kernel';

import type {
  GroupMembership,
  MembershipStatus,
  VolunteerGroup,
} from '../domain/volunteer-group';
import {
  GroupDate,
  GroupFields,
  GroupNotice,
  GroupPagination,
  GroupStatusBadge,
} from './group-controls';
import {
  codeOf,
  groupsPath,
  useGroupAction,
  useGroupPaging,
  useGroupRead,
  type GroupScreenProps,
} from './group-state';
import { GroupCandidatePicker } from './group-candidate-picker';

const changedOnServer = new Set<AppErrorCode>([
  'group-stale',
  'group-archived',
  'group-member-active',
  'group-member-ended',
  'mutation-uncertain',
  'not-found',
]);

type Confirmation =
  | { kind: 'archive'; revision: number }
  | { kind: 'end'; member: GroupMembership };
interface Draft {
  readonly name: string;
  readonly description: string;
  readonly revision: number;
}

export function GroupDetailPage(
  props: GroupScreenProps & { readonly groupId: string },
) {
  const { service, scope, groupId, canManage, onForbidden } = props;
  const { t } = useTranslation();
  const client = useQueryClient();
  const [status, setStatus] = useState<MembershipStatus>('active');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [syncRequired, setSyncRequired] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlight = useRef(false);
  const [candidateEpoch, setCandidateEpoch] = useState(0);
  const activePaging = useGroupPaging();
  const endedPaging = useGroupPaging();
  const action = useGroupAction(onForbidden);
  const detailKey = [scope, groupId, 'detail'];
  const groupQuery = useGroupRead(
    detailKey,
    () => service.get(groupId),
    onForbidden,
  );
  const active = useGroupRead(
    [scope, groupId, 'active', activePaging.afterId],
    () =>
      service.listMemberships(groupId, {
        status: 'active',
        afterId: activePaging.afterId,
      }),
    onForbidden,
    !!groupQuery.data,
  );
  const ended = useGroupRead(
    [scope, groupId, 'ended', endedPaging.afterId],
    () =>
      service.listMemberships(groupId, {
        status: 'ended',
        afterId: endedPaging.afterId,
      }),
    onForbidden,
    !!groupQuery.data,
  );
  const group = groupQuery.data;
  const current = status === 'active' ? active : ended;
  const paging = status === 'active' ? activePaging : endedPaging;
  const denied =
    action.error === 'forbidden' ||
    [groupQuery.error, active.error, ended.error].some(
      (error) => codeOf(error) === 'forbidden',
    );
  const editable = !!group && group.status === 'active' && canManage;
  const busy = action.pending || refreshing || syncRequired;

  async function refresh() {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setSyncRequired(true);
    const results = await Promise.all([
      groupQuery.refetch(),
      active.refetch(),
      ended.refetch(),
    ]);
    setSyncRequired(results.some((result) => !result.isSuccess));
    setRefreshing(false);
    refreshInFlight.current = false;
  }

  function handleChange<T>(result: Result<T>, onSuccess: (value: T) => void) {
    if (result.ok) {
      onSuccess(result.value);
    } else if (changedOnServer.has(result.error.code)) {
      if (draft) setNeedsReview(true);
      setCandidateEpoch((epoch) => epoch + 1);
      void refresh();
    }
  }

  function updateCachedGroup(value: VolunteerGroup) {
    client.setQueryData(['groups', ...detailKey], value);
  }

  function refreshAfterMembership() {
    setCandidateEpoch((epoch) => epoch + 1);
    void refresh();
  }

  function confirmChange() {
    if (busy || !editable || !confirmation) return;
    setConfirmation(null);
    if (confirmation.kind === 'archive') {
      void action.run(
        () => service.archive({ groupId, revision: confirmation.revision }),
        (result) => {
          handleChange(result, updateCachedGroup);
        },
      );
    } else {
      void action.run(
        () => service.endMembership(groupId, confirmation.member.id),
        (result) => {
          handleChange(result, refreshAfterMembership);
        },
      );
    }
  }

  if (denied) return <GroupNotice code="forbidden" />;
  if (!group)
    return (
      <section className="admin-page">
        <Link to={groupsPath}>{t('groups.back')}</Link>
        {groupQuery.error ? (
          <>
            <GroupNotice code={codeOf(groupQuery.error)} />
            <Button onClick={() => void groupQuery.refetch()}>
              {t('groups.refresh')}
            </Button>
          </>
        ) : (
          <LoadingState>{t('common.loading')}</LoadingState>
        )}
      </section>
    );

  return (
    <section className="admin-page">
      <PageHeader
        title={group.name}
        actions={<GroupStatusBadge status={group.status} />}
      />
      <Link to={groupsPath}>{t('groups.back')}</Link>
      <div className="panel">
        <p className="muted">
          {group.id} · {t('groups.createdAt')}{' '}
          <GroupDate value={group.createdAt} />
        </p>
        {group.description ? <p>{group.description}</p> : null}
        {group.archivedAt ? (
          <p>
            {t('groups.archivedAt')} <GroupDate value={group.archivedAt} />
          </p>
        ) : null}
        {editable && !draft ? (
          <div className="form-actions">
            <Button
              disabled={busy || !!confirmation}
              onClick={() => {
                action.clear();
                setNeedsReview(false);
                setDraft({
                  name: group.name,
                  description: group.description ?? '',
                  revision: group.revision,
                });
              }}
            >
              {t('groups.edit')}
            </Button>
            <Button
              disabled={busy || !!confirmation}
              onClick={() => {
                action.clear();
                setConfirmation({ kind: 'archive', revision: group.revision });
              }}
            >
              {t('groups.archive')}
            </Button>
          </div>
        ) : null}
      </div>
      {action.error ? <GroupNotice code={action.error} /> : null}
      {action.error === 'group-active-memberships' ? (
        <Button
          onClick={() => {
            setStatus('active');
            activePaging.first();
            void active.refetch();
          }}
        >
          {t('groups.showActive')}
        </Button>
      ) : null}
      {syncRequired ? (
        <div className="form-actions">
          <Button disabled={refreshing} onClick={() => void refresh()}>
            {t('groups.refresh')}
          </Button>
          {refreshing ? (
            <LoadingState>{t('common.loading')}</LoadingState>
          ) : null}
        </div>
      ) : null}
      {groupQuery.error ? (
        <GroupNotice code={codeOf(groupQuery.error)} />
      ) : null}

      {draft ? (
        <form
          className="panel form-grid"
          aria-label={t('groups.edit')}
          onSubmit={(event) => {
            event.preventDefault();
            if (!editable || busy || needsReview) return;
            void action.run(
              () =>
                service.update({ groupId, revision: draft.revision }, draft),
              (result) => {
                handleChange(result, (value) => {
                  updateCachedGroup(value);
                  setDraft(null);
                });
              },
            );
          }}
        >
          <h2>{t('groups.edit')}</h2>
          {needsReview && editable ? (
            <>
              <Notice tone="warning">{t('groups.reviewVersion')}</Notice>
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft({ ...draft, revision: group.revision });
                  setNeedsReview(false);
                  action.clear();
                }}
              >
                {t('groups.useRevision')}
              </Button>
            </>
          ) : null}
          <GroupFields
            name={draft.name}
            description={draft.description}
            readOnly={!editable || action.pending}
            onName={(name) => {
              setDraft({ ...draft, name });
            }}
            onDescription={(description) => {
              setDraft({ ...draft, description });
            }}
          />
          <div className="form-actions">
            {editable ? (
              <Button
                type="submit"
                variant="primary"
                disabled={busy || needsReview}
              >
                {t('groups.save')}
              </Button>
            ) : null}
            <Button
              disabled={action.pending}
              onClick={() => {
                setDraft(null);
                setNeedsReview(false);
                action.clear();
              }}
            >
              {t('groups.discard')}
            </Button>
          </div>
        </form>
      ) : null}

      {confirmation && editable ? (
        <section className="panel" aria-label={t('groups.confirm')}>
          <p>
            {confirmation.kind === 'archive'
              ? t('groups.confirmArchive', { group: group.name })
              : t('groups.confirmEnd', {
                  volunteer: confirmation.member.volunteerName,
                })}
          </p>
          <div className="form-actions">
            <Button variant="primary" disabled={busy} onClick={confirmChange}>
              {confirmation.kind === 'archive'
                ? t('groups.confirmArchiveAction')
                : t('groups.confirmEndAction')}
            </Button>
            <Button
              onClick={() => {
                setConfirmation(null);
              }}
            >
              {t('groups.cancel')}
            </Button>
          </div>
        </section>
      ) : null}

      <section aria-label={t('groups.members')}>
        <h2>{t('groups.members')}</h2>
        <div className="form-actions">
          <Button
            aria-pressed={status === 'active'}
            onClick={() => {
              if (status !== 'active') activePaging.first();
              setStatus('active');
            }}
          >
            {t('groups.activeMembers')}
          </Button>
          <Button
            aria-pressed={status === 'ended'}
            onClick={() => {
              if (status !== 'ended') endedPaging.first();
              setStatus('ended');
            }}
          >
            {t('groups.history')}
          </Button>
        </div>
        {current.isFetching ? (
          <LoadingState>{t('common.loading')}</LoadingState>
        ) : null}
        {current.error ? (
          <>
            <GroupNotice code={codeOf(current.error)} />
            <Button disabled={busy} onClick={() => void current.refetch()}>
              {t('groups.refreshMembers')}
            </Button>
          </>
        ) : null}
        {current.data && !current.error ? (
          <>
            {current.data.items.length ? (
              <TableRegion
                aria-label={t(
                  status === 'active'
                    ? 'groups.activeMembers'
                    : 'groups.history',
                )}
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('groups.candidate')}</th>
                      <th>{t('groups.startedAt')}</th>
                      {status === 'ended' ? (
                        <th>{t('groups.endedAt')}</th>
                      ) : null}
                      {editable && status === 'active' ? (
                        <th>{t('groups.actions')}</th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {current.data.items.map((member) => (
                      <tr key={member.id}>
                        <td>
                          {member.volunteerName}
                          <div className="muted">{member.volunteerId}</div>
                        </td>
                        <td>
                          <GroupDate value={member.startedAt} />
                        </td>
                        {status === 'ended' && member.endedAt ? (
                          <td>
                            <GroupDate value={member.endedAt} />
                          </td>
                        ) : null}
                        {editable && status === 'active' ? (
                          <td>
                            <Button
                              disabled={busy || !!confirmation || !!draft}
                              onClick={() => {
                                action.clear();
                                setConfirmation({ kind: 'end', member });
                              }}
                            >
                              {t('groups.end')}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableRegion>
            ) : (
              <EmptyState
                title={t(
                  status === 'active' ? 'groups.noActive' : 'groups.noHistory',
                )}
              />
            )}
            <GroupPagination
              paging={paging}
              nextId={current.data.nextId}
              disabled={busy || current.isFetching}
            />
          </>
        ) : null}
        {editable && status === 'active' ? (
          <GroupCandidatePicker
            {...props}
            key={candidateEpoch}
            disabled={busy || !!confirmation || !!draft}
            onArchived={refreshAfterMembership}
            onAdd={(volunteerId) => {
              if (!busy)
                void action.run(
                  () => service.addMember(groupId, volunteerId),
                  (result) => {
                    handleChange(result, refreshAfterMembership);
                  },
                );
            }}
          />
        ) : null}
      </section>
    </section>
  );
}
