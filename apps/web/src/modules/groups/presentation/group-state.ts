import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AppResultError,
  failure,
  unwrapResult,
  type AppErrorCode,
  type Result,
} from '@sistema-voluntariado/shared-kernel';
import { useQuery } from '@tanstack/react-query';
import type { GroupManagementService } from '../application/group-management-service';

export const groupsPath = '/app/admin/groups';

export interface GroupScreenProps {
  readonly service: GroupManagementService;
  readonly scope: string;
  readonly canManage: boolean;
  readonly canReadVolunteerRegistry: boolean;
  readonly onForbidden: () => void;
}

export function useGroupRead<T>(
  key: readonly unknown[],
  read: () => Promise<Result<T>>,
  onForbidden: () => void,
  enabled = true,
) {
  const query = useQuery({
    queryKey: ['groups', ...key],
    queryFn: () => unwrapResult(read()),
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (codeOf(query.error) === 'forbidden') onForbidden();
  }, [query.error, onForbidden]);
  return query;
}

export function codeOf(error: unknown): AppErrorCode {
  return error instanceof AppResultError ? error.appError.code : 'unexpected';
}

export function useGroupAction(onForbidden: () => void) {
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AppErrorCode | null>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run<T>(
    operation: () => Promise<Result<T>>,
    onResult: (result: Result<T>) => void,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);

    let result: Result<T>;
    try {
      result = await operation();
    } catch {
      result = failure({
        code: 'mutation-uncertain',
        message: 'Group mutation could not be confirmed.',
      });
    }
    if (!mounted.current) return;

    inFlight.current = false;
    setPending(false);
    setError(result.ok ? null : result.error.code);
    if (!result.ok && result.error.code === 'forbidden') onForbidden();
    onResult(result);
  }
  return {
    pending,
    error,
    run,
    clear: () => {
      setError(null);
    },
  };
}

export function useGroupPaging() {
  const [anchors, setAnchors] = useState<readonly string[]>([]);
  return {
    afterId: anchors.at(-1),
    page: anchors.length + 1,
    first: () => {
      setAnchors([]);
    },
    next: (id: string) => {
      setAnchors((current) => [...current, id]);
    },
    previous: () => {
      setAnchors((current) => current.slice(0, -1));
    },
  };
}
