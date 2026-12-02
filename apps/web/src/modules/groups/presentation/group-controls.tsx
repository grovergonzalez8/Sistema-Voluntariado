import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppErrorCode } from '@sistema-voluntariado/shared-kernel';
import { Button, Field, Notice, StatusBadge } from '@sistema-voluntariado/ui';
import type { GroupSummary } from '../domain/volunteer-group';
import type { useGroupPaging } from './group-state';

export function GroupNotice({ code }: { readonly code: AppErrorCode }) {
  const { t } = useTranslation();
  return (
    <Notice tone="error">
      {t('groups.errors.' + code, {
        defaultValue: t('groups.errors.unexpected'),
      })}
    </Notice>
  );
}

export function GroupStatusBadge({ status }: Pick<GroupSummary, 'status'>) {
  const { t } = useTranslation();
  return (
    <StatusBadge tone={status === 'active' ? 'success' : 'neutral'}>
      {t('groups.status.' + status)}
    </StatusBadge>
  );
}

export function GroupDate({ value }: { readonly value: string }) {
  const { i18n } = useTranslation();
  return (
    <time dateTime={value}>
      {new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'America/La_Paz',
      }).format(new Date(value))}
    </time>
  );
}

export function GroupFields({
  name,
  description,
  onName,
  onDescription,
  readOnly,
}: {
  readonly name: string;
  readonly description: string;
  readonly onName: (value: string) => void;
  readonly onDescription: (value: string) => void;
  readonly readOnly: boolean;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <>
      <Field
        label={t('groups.name')}
        name="groupName"
        value={name}
        required
        readOnly={readOnly}
        onChange={(event) => {
          onName(event.target.value);
        }}
      />
      <div className="field">
        <label htmlFor={descriptionId}>{t('groups.description')}</label>
        <textarea
          id={descriptionId}
          name="groupDescription"
          rows={4}
          value={description}
          readOnly={readOnly}
          onChange={(event) => {
            onDescription(event.target.value);
          }}
        />
      </div>
    </>
  );
}

export function GroupPagination({
  paging,
  nextId,
  disabled,
}: {
  readonly paging: ReturnType<typeof useGroupPaging>;
  readonly nextId: string | null;
  readonly disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <nav className="pagination" aria-label={t('groups.pagination')}>
      <Button
        onClick={paging.previous}
        disabled={disabled || paging.page === 1}
      >
        {t('groups.previous')}
      </Button>
      <span>{t('groups.page', { page: paging.page })}</span>
      <Button
        onClick={() => {
          if (nextId) paging.next(nextId);
        }}
        disabled={disabled || !nextId}
      >
        {t('groups.next')}
      </Button>
    </nav>
  );
}
